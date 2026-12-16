// One OpenDocument table to a worksheet. Repeated rows and columns are expanded under budgets,
// so a hostile `number-rows-repeated` cannot allocate more than the load limit allows.
import { MAX_COL, MAX_ROW, type CellRange } from '../address';
import { addRunRange, type readValidations } from './read-validations';
import { readConditionalFormats, readStyleMaps } from './conditional';
import { putCell } from '../cells';
import { styleAt, internStyle } from '../styles';
import type { Cell, ColumnInfo, Comment, Hyperlink, RowInfo, Workbook, Worksheet } from '../model';
import { createWorksheet } from '../workbook';
import { readCell, readNote, storableHref } from './read-cell';
import { MAX_EMPTY_STYLED_RUN, NS, attr, intAttr, is, kids } from './odf';
import type { OdsStyleBook } from './styles-read';
import type { PictureReader } from './pictures';
import { StyleRanges } from './style-ranges';

export interface SheetContext {
	workbook: Workbook;
	pictures: PictureReader;
	styles: OdsStyleBook;
	validations: ReturnType<typeof readValidations>;
	/** Messages for load warnings, deduplicated. */
	warn(message: string): void;
	/**
	 * What is left to allocate: `cells` stored cells, `empty` of them formatting-only cells, and
	 * `rows` row records (hidden, sized or grouped rows) for the whole workbook.
	 */
	budget: { cells: number; empty: number; rows: number };
}

const hiddenBy = (el: Element): boolean => {
	const v = attr(el, NS.table, 'visibility');
	return v === 'collapse' || v === 'filter';
};

function readColumns(
	table: Element,
	sheet: Worksheet,
	ctx: SheetContext,
	mapped: StyleRanges,
): number[] {
	const defaults: number[] = [];
	let col = 0;
	const visit = (parent: Element, depth: number, collapsed: boolean): void => {
		for (const el of kids(parent)) {
			if (el.namespaceURI !== NS.table) continue;
			if (el.localName === 'table-column') {
				const rep = Math.min(
					intAttr(el, NS.table, 'number-columns-repeated', 1),
					MAX_COL + 1 - col,
				);
				if (rep <= 0) return;
				const size = ctx.styles.columnWidth(attr(el, NS.table, 'style-name'));
				const styleName = attr(el, NS.table, 'default-cell-style-name');
				const styleId = ctx.styles.cellStyle(styleName);
				mapped.column(col, rep, styleName);
				const info: ColumnInfo = { min: col, max: col + rep - 1 };
				const hidden = hiddenBy(el) || size.hidden || collapsed;
				if (size.width) {
					info.width = size.width;
					info.customWidth = true;
				}
				if (hidden) info.hidden = true;
				if (styleId) info.styleId = styleId;
				if (depth) info.outlineLevel = Math.min(depth, 7);
				const plainWidth = !size.width || Math.abs(size.width - 9.140625) < 0.05;
				if (hidden || styleId || depth || !plainWidth) {
					if (plainWidth) delete info.width;
					sheet.columns.push(info);
				}
				if (styleId) for (let i = col; i < col + rep; i++) defaults[i] = styleId;
				col += rep;
			} else if (/^table-(?:column-group|columns|header-columns)$/.test(el.localName)) {
				const group = el.localName === 'table-column-group';
				visit(
					el,
					group ? depth + 1 : depth,
					collapsed || (group && attr(el, NS.table, 'display') === 'false'),
				);
			}
		}
	};
	visit(table, 0, false);
	return defaults;
}

/** Reads `table` into a new worksheet of `ctx.workbook` (the sheet is not added to it). */
export function readTable(table: Element, sheetId: number, ctx: SheetContext): Worksheet {
	const name = attr(table, NS.table, 'name') || `Sheet${sheetId}`;
	const sheet = createWorksheet(name, sheetId);
	const props = ctx.styles.table(attr(table, NS.table, 'style-name'));
	if (!props.visible) sheet.state = 'hidden';
	if (props.rtl) sheet.view.rightToLeft = true;
	if (props.tabColor) sheet.tabColor = { rgb: props.tabColor };
	if (['true', '1'].includes(attr(table, NS.table, 'protected') ?? '')) {
		sheet.protection = { sheet: true };
		if (attr(table, NS.table, 'protection-key'))
			ctx.warn('Sheet protection was imported without its OpenDocument password.');
	}
	const mapped = new StyleRanges(ctx);
	const defaults = readColumns(table, sheet, ctx, mapped);
	const heights = new Map<number, number>();
	const links: Hyperlink[] = [];
	const notes: Comment[] = [];
	const validations = new Map<string, CellRange[]>();
	let row = 0;
	let truncated = false;

	const readRow = (el: Element, depth: number, collapsed: boolean): void => {
		const rep = Math.min(intAttr(el, NS.table, 'number-rows-repeated', 1), MAX_ROW + 1 - row);
		if (rep <= 0) return;
		const size = ctx.styles.rowHeight(attr(el, NS.table, 'style-name'));
		const rowStyleName = attr(el, NS.table, 'default-cell-style-name');
		const mapCells = mapped.row(row, rep, rowStyleName);
		const rowStyle = rowStyleName ? ctx.styles.cellStyle(rowStyleName) : undefined;
		const hidden = hiddenBy(el) || collapsed;
		const cells: { col: number; cell: Cell }[] = [];
		const rowLinks: { col: number; href: string }[] = [];
		const rowNotes: Comment[] = [];
		const rowMerges: { col: number; rows: number; cols: number }[] = [];
		let col = 0;
		for (const c of kids(el)) {
			if (c.namespaceURI !== NS.table) continue;
			const isCell = c.localName === 'table-cell';
			if (!isCell && c.localName !== 'covered-table-cell') continue;
			const run = Math.min(intAttr(c, NS.table, 'number-columns-repeated', 1), MAX_COL + 1 - col);
			if (run <= 0) break;
			const validation = attr(c, NS.table, 'content-validation-name');
			if (validation)
				addRunRange(validations, validation, {
					start: { row, col },
					end: { row: row + rep - 1, col: col + run - 1 },
				});
			ctx.pictures.collect(c, sheet, { row, col }, rep > 1 || run > 1);
			if (!isCell) {
				col += run;
				continue;
			}
			const explicit = attr(c, NS.table, 'style-name');
			mapCells(col, run, explicit);
			const inherited = rowStyle ?? defaults[col] ?? 0;
			const style = explicit ? ctx.styles.cellStyle(explicit) : inherited;
			const read = readCell(
				c,
				row,
				col,
				ctx.workbook.date1904 === true,
				ctx.styles,
				styleAt(ctx.workbook, style).font,
			);
			if (read.truncated) ctx.warn('Some cell text was longer than Excel allows and was cut.');
			if (read.guideDropped)
				ctx.warn('Some phonetic guides or their formatting could not be imported.');
			let styleId = style;
			if (read.kind === 'date' || read.kind === 'time' || read.kind === 'percentage') {
				const base = styleAt(ctx.workbook, style);
				if (base.numFmt === 'General')
					styleId = internStyle(ctx.workbook, {
						...base,
						numFmt: read.kind === 'date' ? 'yyyy-mm-dd' : read.kind === 'time' ? 'hh:mm:ss' : '0%',
					});
			}
			const hasContent = read.cell.value !== null || read.cell.formula !== undefined;
			if (read.formulaDropped)
				ctx.warn('Some formulas could not be converted; their last values were kept.');
			const crossesColumns = rowStyle === undefined && run > 1 && col < defaults.length;
			if (hasContent || styleId !== inherited || (explicit && crossesColumns)) {
				if (styleId) read.cell.styleId = styleId;
				const keep = hasContent || run <= MAX_EMPTY_STYLED_RUN;
				if (keep) {
					const copies = hasContent ? Math.min(run, 1 + Math.max(0, ctx.budget.cells)) : run;
					for (let k = 0; k < copies; k++) {
						const cell = k === 0 ? read.cell : { ...read.cell };
						if (crossesColumns) {
							const id = defaults[col + k] ?? 0;
							if (explicit && !hasContent && styleId === id) continue;
							if (!explicit && id !== inherited) {
								if (id) cell.styleId = id;
								else delete cell.styleId;
							}
						}
						cells.push({ col: col + k, cell });
					}
					if (read.cell.arrayRange === undefined && read.href) {
						const target = storableHref(read.href);
						if (target) rowLinks.push({ col, href: target });
					}
				} else ctx.warn('Formatting of very long empty runs was not loaded.');
			}
			const note = readNote(c, row, col);
			if (note) rowNotes.push(note);
			const spanC = intAttr(c, NS.table, 'number-columns-spanned', 1);
			const spanR = intAttr(c, NS.table, 'number-rows-spanned', 1);
			if (spanC > 1 || spanR > 1) rowMerges.push({ col, rows: spanR, cols: spanC });
			col += run;
		}
		mapCells(col, MAX_COL + 1 - col);
		// A repeated row is a run of equal rows: each gets its cells, merges, links and notes.
		const withCells = cells.length > 0;
		// An automatic height on a row with no cells is just the default: Excel writes it on the
		// million trailing rows of a sheet.
		const needsInfo =
			hidden ||
			size.custom ||
			rowStyle !== undefined ||
			depth > 0 ||
			(withCells && size.height !== undefined);
		const extras = rowLinks.length > 0 || rowNotes.length > 0 || rowMerges.length > 0;
		if (withCells || needsInfo || extras) {
			for (let r = 0; r < rep; r++) {
				const index = row + r;
				if (withCells && ctx.budget.cells <= 0) {
					truncated = true;
					break;
				}
				// Rows without cells cost a row record each, so a long repeat cannot run on unbounded.
				if (!withCells) {
					if (ctx.budget.rows <= 0) {
						ctx.warn('Formatting of very many rows was not loaded.');
						break;
					}
					ctx.budget.rows--;
				}
				for (const { col: c, cell } of cells) {
					const empty = cell.value === null && cell.formula === undefined;
					if (ctx.budget.cells <= 0) {
						truncated = true;
						break;
					}
					if (empty && ctx.budget.empty <= 0) {
						ctx.warn('Formatting of very many empty cells was not loaded.');
						continue;
					}
					ctx.budget.cells--;
					if (empty) ctx.budget.empty--;
					putCell(sheet, index, c, r === 0 ? cell : { ...cell });
				}
				for (const l of rowLinks)
					links.push({
						range: { start: { row: index, col: l.col }, end: { row: index, col: l.col } },
						target: l.href,
					});
				for (const n of rowNotes) notes.push({ ...n, address: { row: index, col: n.address.col } });
				for (const m of rowMerges)
					sheet.merges.push({
						start: { row: index, col: m.col },
						end: {
							row: Math.min(index + m.rows - 1, MAX_ROW),
							col: Math.min(m.col + m.cols - 1, MAX_COL),
						},
					});
				if (!needsInfo) continue;
				if (withCells) {
					if (ctx.budget.rows <= 0) {
						ctx.warn('Formatting of very many rows was not loaded.');
						continue;
					}
					ctx.budget.rows--;
				}
				const info: RowInfo = {};
				if (rowStyle !== undefined) info.styleId = rowStyle;
				if (size.height) info.height = size.height;
				if (size.custom) info.customHeight = true;
				if (hidden) info.hidden = true;
				if (depth) info.outlineLevel = Math.min(depth, 7);
				if (attr(el, NS.table, 'visibility') === 'filter') info.filteredOut = true;
				sheet.rowInfo.set(index, info);
				if (size.height && !size.custom && !hidden) heights.set(index, size.height);
			}
		}
		row += rep;
	};

	const visit = (parent: Element, depth: number, collapsed: boolean): void => {
		for (const el of kids(parent)) {
			if (el.namespaceURI !== NS.table || row > MAX_ROW) continue;
			if (el.localName === 'table-row') readRow(el, depth, collapsed);
			else if (el.localName === 'table-row-group')
				visit(el, depth + 1, collapsed || attr(el, NS.table, 'display') === 'false');
			else if (el.localName === 'table-rows' || el.localName === 'table-header-rows')
				visit(el, depth, collapsed);
		}
	};
	visit(table, 0, false);

	// The most common automatic row height is the sheet's default; other rows keep theirs.
	const counts = new Map<number, number>();
	for (const h of heights.values()) counts.set(h, (counts.get(h) ?? 0) + 1);
	let mode = sheet.defaultRowHeight;
	let best = 0;
	for (const [h, n] of counts)
		if (n > best) {
			best = n;
			mode = h;
		}
	if (best) sheet.defaultRowHeight = mode;
	for (const [index, h] of heights) {
		if (h !== mode) continue;
		const info = sheet.rowInfo.get(index);
		if (!info) continue;
		delete info.height;
		if (!Object.keys(info).length) sheet.rowInfo.delete(index);
	}
	sheet.hyperlinks = links;
	sheet.comments = notes;
	sheet.dataValidations = ctx.validations(validations);
	mapped.trailingRows(row);
	readStyleMaps(mapped.ranges, sheet, ctx);
	if (truncated)
		ctx.warn('The workbook is larger than the cell limit, so the rest was not loaded.');
	for (const child of kids(table)) {
		if (is(child, NS.office, 'forms') && kids(child).length)
			ctx.warn('Form controls are not imported.');
		else if (
			is(child, NS.table, 'content-validations') ||
			child.localName === 'content-validations'
		)
			ctx.warn('Data validation was not imported.');
		else if (is(child, NS.calcext, 'conditional-formats'))
			readConditionalFormats(child, sheet, ctx);
		else if (child.localName === 'conditional-formats')
			ctx.warn('Conditional formatting was not imported.');
		else if (child.localName === 'shapes') {
			if (kids(child).length) ctx.pictures.collect(child, sheet);
			else ctx.warn('Drawings, charts and images were not imported.');
		}
	}
	return sheet;
}
