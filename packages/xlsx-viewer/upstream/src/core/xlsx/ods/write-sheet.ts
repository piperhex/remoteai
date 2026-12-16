// One worksheet to an OpenDocument `table:table`: columns, rows, cells, merges, notes and links.
import { MAX_COL, keyToAddress } from '../address';
import type { PictureWriter } from './write-pictures';
import { columnWidthToPixels } from '../layout/units';
import type { Workbook, Worksheet } from '../model';
import { colorHex, type WrittenStyles } from './styles-write';
import { esc, pointsToCm } from './odf';
import { outline } from './write-groups';
import { cellXml, noteXml } from './write-cell';
import { validationRows, rowCells } from './write-validations';
import { printRanges } from './print';
import { conditionalXml } from './write-conditional';

export interface SheetWriteContext {
	tableFormula: ReturnType<typeof import('./formula-write').tableFormulas>;
	workbook: Workbook;
	styles: WrittenStyles;
	/** Automatic styles of columns, rows and tables (`co`, `ro`, `ta`). */
	auto: string[];
	validations: string[];
	pictures: PictureWriter;
	loss: Set<string>;
	/** Style name allocators, shared by every sheet so names stay unique in the document. */
	names?: { cols: Names; rows: Names; tables: Names };
}

const MAX_MERGE_AREA = 250_000;
const cm = (n: number): string => `${Math.round(n * 1e6) / 1e6}cm`;

export class Names {
	private readonly byKey = new Map<string, string>();
	constructor(
		private readonly prefix: string,
		private readonly sink: string[],
	) {}
	get(key: string, markup: (name: string) => string): string {
		let name = this.byKey.get(key);
		if (!name) {
			name = `${this.prefix}${this.byKey.size + 1}`;
			this.byKey.set(key, name);
			this.sink.push(markup(name));
		}
		return name;
	}
}

function linkMap(sheet: Worksheet): Map<number, string> {
	const map = new Map<number, string>();
	let cellCount = 0;
	for (const row of sheet.rows.values()) cellCount += row.size;
	for (const link of sheet.hyperlinks) {
		const target = link.target ?? (link.location ? `#${link.location}` : undefined);
		if (!target || /^\s*(?:javascript|vbscript|data):/i.test(target)) continue;
		const { start, end } = link.range;
		const area = (end.row - start.row + 1) * (end.col - start.col + 1);
		const mark = (r: number, c: number): void => {
			const key = r * (MAX_COL + 1) + c;
			if (!map.has(key)) map.set(key, target);
		};
		if (area <= cellCount) {
			for (let r = start.row; r <= end.row; r++)
				for (let c = start.col; c <= end.col; c++) if (sheet.rows.get(r)?.has(c)) mark(r, c);
		} else {
			for (const [r, row] of sheet.rows)
				if (r >= start.row && r <= end.row)
					for (const c of row.keys()) if (c >= start.col && c <= end.col) mark(r, c);
		}
	}
	return map;
}

/** The `table:table` markup of `sheet`. */
export function sheetXml(
	sheet: Worksheet,
	ctx: SheetWriteContext,
	local: string,
	master: string,
): string {
	ctx.names ??= {
		cols: new Names('co', ctx.auto),
		rows: new Names('ro', ctx.auto),
		tables: new Names('ta', ctx.auto),
	};
	const { cols, rows: rowsN, tables } = ctx.names;
	const tab = colorHex(ctx.workbook, sheet.tabColor);
	const tableStyle = tables.get(
		`${sheet.state}|${tab}|${sheet.view.rightToLeft}|${master}`,
		(name) =>
			`<style:style style:name="${name}" style:family="table"${master}><style:table-properties table:display="${sheet.state === 'visible'}"${tab ? ` table:tab-color="${tab}"` : ''} style:writing-mode="${sheet.view.rightToLeft ? 'rl-tb' : 'lr-tb'}"/></style:style>`,
	);
	// Merged cells: top-left spans, the rest are covered. Huge merges are skipped.
	const spans = new Map<number, { rows: number; cols: number }>();
	const anchors = new Map<number, Set<number>>();
	const covered = new Map<number, Set<number>>();
	for (const m of sheet.merges) {
		const rows = m.end.row - m.start.row + 1;
		const width = m.end.col - m.start.col + 1;
		if (rows * width > MAX_MERGE_AREA) {
			ctx.loss.add('Very large merged cells were saved unmerged.');
			continue;
		}
		spans.set(m.start.row * (MAX_COL + 1) + m.start.col, { rows, cols: width });
		let starts = anchors.get(m.start.row);
		if (!starts) anchors.set(m.start.row, (starts = new Set()));
		starts.add(m.start.col);
		for (let r = m.start.row; r <= m.end.row; r++)
			for (let c = m.start.col; c <= m.end.col; c++) {
				if (r === m.start.row && c === m.start.col) continue;
				let set = covered.get(r);
				if (!set) covered.set(r, (set = new Set()));
				set.add(c);
			}
	}
	const validations = validationRows(sheet, ctx);
	const pictures = ctx.pictures.forSheet(ctx.workbook, sheet, ctx.loss);
	let lastCol = validations.lastCol;
	for (const key of pictures.keys()) {
		const { row, col } = keyToAddress(key);
		let starts = anchors.get(row);
		if (!starts) anchors.set(row, (starts = new Set()));
		starts.add(col);
		lastCol = Math.max(lastCol, col);
	}
	for (const columns of covered.values())
		for (const col of columns) lastCol = Math.max(lastCol, col);
	for (const note of sheet.comments) lastCol = Math.max(lastCol, note.address.col);
	for (const row of sheet.rows.values()) for (const c of row.keys()) lastCol = Math.max(lastCol, c);
	for (const c of sheet.columns) lastCol = Math.max(lastCol, Math.min(c.max, MAX_COL));
	const defaultPx = columnWidthToPixels(sheet.defaultColWidth ?? 9.140625);
	const protection = sheet.protection?.sheet ? ' table:protected="true"' : '';
	let out = `<table:table table:name="${esc(sheet.name)}" table:style-name="${tableStyle}"${protection}${printRanges(sheet)}>`;
	const columnGroup = outline('column');
	const rowGroup = outline('row');
	const styledColumns = new Set<number>();
	let run: { key: string; count: number; xml: (n: number) => string } | undefined;
	const flush = (): void => {
		if (run) out += run.xml(run.count);
		run = undefined;
	};
	for (let c = 0; c <= lastCol; c++) {
		const info = sheet.columns.find((i) => c >= i.min && c <= i.max);
		const px = info?.width ? columnWidthToPixels(info.width) : defaultPx;
		const hidden = info?.hidden === true;
		const styleId = info?.styleId ?? 0;
		if (styleId) styledColumns.add(c);
		const key = `${px}|${hidden}|${styleId}|${info?.outlineLevel ?? 0}`;
		if (run?.key === key) {
			run.count++;
			continue;
		}
		flush();
		out += columnGroup(info?.outlineLevel);
		const name = cols.get(
			`${px}`,
			(n) =>
				`<style:style style:name="${n}" style:family="table-column"><style:table-column-properties style:column-width="${cm((px / 96) * 2.54)}"/></style:style>`,
		);
		const style = styleId ? ctx.styles.use(styleId).name : undefined;
		run = {
			key,
			count: 1,
			xml: (n) =>
				`<table:table-column table:style-name="${name}"${hidden ? ' table:visibility="collapse"' : ''}${n > 1 ? ` table:number-columns-repeated="${n}"` : ''}${style ? ` table:default-cell-style-name="${style}"` : ''}/>`,
		};
	}
	flush();
	out += columnGroup();
	if (lastCol < 0) out += '<table:table-column/>';
	const rowSet = new Set<number>([...sheet.rows.keys(), ...covered.keys()]);
	for (const [r, info] of sheet.rowInfo)
		if (info.hidden || info.height !== undefined || info.styleId !== undefined || info.outlineLevel)
			rowSet.add(r);
	for (const r of anchors.keys()) rowSet.add(r);
	const notes = new Map<number, Worksheet['comments'][number]>();
	const noteCols = new Map<number, number[]>();
	for (const note of sheet.comments) {
		const { row, col } = note.address;
		const key = row * (MAX_COL + 1) + col;
		if (!notes.has(key)) {
			notes.set(key, note);
			noteCols.set(row, [...(noteCols.get(row) ?? []), col]);
		}
		rowSet.add(row);
	}
	const links = linkMap(sheet);
	for (const { row: r, count, columns } of validations.rows(rowSet)) {
		const info = sheet.rowInfo.get(r);
		out += rowGroup(info?.outlineLevel);
		const repeat = count > 1 ? ` table:number-rows-repeated="${count}"` : '';
		if (!rowSet.has(r)) {
			out += `<table:table-row${repeat}>`;
			for (const cell of rowCells(new Set(), columns, ctx.loss)) {
				const copies = cell.count > 1 ? ` table:number-columns-repeated="${cell.count}"` : '';
				out += `<table:table-cell${copies}${cell.validation}/>`;
			}
			out += '</table:table-row>';
			continue;
		}
		const height = info?.height ?? sheet.defaultRowHeight;
		const rowStyle = rowsN.get(
			`${height}|${info?.customHeight === true}`,
			(n) =>
				`<style:style style:name="${n}" style:family="table-row"><style:table-row-properties style:row-height="${cm(pointsToCm(height))}" style:use-optimal-row-height="${info?.customHeight === true ? 'false' : 'true'}"/></style:style>`,
		);
		const fallback =
			info?.styleId === undefined
				? ''
				: ` table:default-cell-style-name="${ctx.styles.use(info.styleId).name}"`;
		const hidden = info?.filteredOut && !info.manuallyHidden ? 'filter' : 'collapse';
		out += `<table:table-row table:style-name="${rowStyle}"${fallback}${info?.hidden ? ` table:visibility="${hidden}"` : ''}>`;
		const cells = sheet.rows.get(r);
		const colSet = new Set<number>([...(cells?.keys() ?? []), ...(covered.get(r) ?? [])]);
		for (const c of noteCols.get(r) ?? []) colSet.add(c);
		for (const c of anchors.get(r) ?? []) colSet.add(c);
		for (const { col: c, count: copies, validation } of rowCells(colSet, columns, ctx.loss)) {
			if (!colSet.has(c))
				out += `<table:table-cell${copies > 1 ? ` table:number-columns-repeated="${copies}"` : ''}${validation}/>`;
			else if (covered.get(r)?.has(c)) {
				const picture = pictures.get(r * (MAX_COL + 1) + c);
				out += picture
					? `<table:covered-table-cell${validation}>${picture}</table:covered-table-cell>`
					: `<table:covered-table-cell${validation}/>`;
			} else {
				const cell = cells?.get(c) ?? { value: null };
				const style = ctx.styles.use(cell.styleId);
				const span = spans.get(r * (MAX_COL + 1) + c);
				out += cellXml(
					cell.formula === undefined
						? cell
						: {
								...cell,
								formula: ctx.tableFormula(cell.formula, sheet, r, c),
							},
					cell.styleId || (cells?.has(c) && (info?.styleId || styledColumns.has(c)))
						? style.name
						: undefined,
					style.kind,
					style.numFmt,
					(
						(span
							? `table:number-columns-spanned="${span.cols}" table:number-rows-spanned="${span.rows}"`
							: '') + validation
					).trim(),
					links.get(r * (MAX_COL + 1) + c),
					noteXml(notes.get(r * (MAX_COL + 1) + c)) + (pictures.get(r * (MAX_COL + 1) + c) ?? ''),
					ctx,
				);
			}
		}
		out += '</table:table-row>';
	}
	out += rowGroup();
	return `${out}${local}${conditionalXml(sheet, ctx)}</table:table>`;
}
