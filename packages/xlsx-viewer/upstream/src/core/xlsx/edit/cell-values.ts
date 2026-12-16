import {
	type CellAddress,
	type CellRange,
	formatAddress,
	normalizeRange,
	rangeContains,
	rangesIntersect,
} from '../address';
import { deleteCell, forEachCellInRange, getCell } from '../cells';
import type { Cell, CellValue, Worksheet } from '../model';
import { applyStylePatch, styleAt } from '../styles';
import {
	type EditContext,
	baseStyleId,
	displayText,
	ensureCell,
	pruneCell,
	sheetAt,
} from './context';
import { parseCellInput, type CellPosition } from './deps';
import type { EditScope, SheetPart } from './history';
import { cellRange } from './range-math';
import { removeConditionalArea } from './clipboard-conditional';
import type { ClearWhat } from './types';
import { renameTableColumnInFormula } from '../formula/table-refs';
import { rewriteFormulas } from './shift-formulas';
import { uniqueHeaders } from './table-header-names';
import { editedFormatting } from './formatted-text';
import { subtotalFormula } from '../table-totals';

/** The table whose header row holds a position, if any. */
function tableHeaderAt(sheet: Worksheet, row: number, col: number) {
	return sheet.tables.find(
		(t) =>
			t.headerRow &&
			t.range.start.row === row &&
			col >= t.range.start.col &&
			col <= t.range.end.col,
	);
}

/** A typed total must survive export even if the previous total used SUBTOTAL. */
function syncTableTotal(sheet: Worksheet, row: number, col: number): void {
	const table = sheet.tables.find(
		(t) =>
			t.totalsRow && t.range.end.row === row && t.range.start.col <= col && t.range.end.col >= col,
	);
	if (!table) return;
	const column = table.columns[col - table.range.start.col];
	if (!column) return;
	const cell = getCell(sheet, row, col);
	const formula = cell?.formula;
	if (
		formula &&
		formula ===
			subtotalFormula(column.totalsRowFunction ?? '', table.displayName || table.name, column.name)
	)
		return;
	delete column.totalsRowLabel;
	delete column.totalsRowFunction;
	delete column.totalsRowFormula;
	if (formula) {
		column.totalsRowFunction = 'custom';
		column.totalsRowFormula = formula;
	} else if (typeof cell?.value === 'string' && cell.value) column.totalsRowLabel = cell.value;
}

/** Keep both header renames and totals edits in sync with the table part. */
export function syncTableHeader(
	ctx: EditContext,
	sheet: Worksheet,
	row: number,
	col: number,
	formulaCells?: readonly CellPosition[],
): void {
	const table = tableHeaderAt(sheet, row, col);
	if (!table) return syncTableTotal(sheet, row, col);
	const column = table.columns[col - table.range.start.col];
	if (!column) return;
	const text = displayText(ctx.workbook, getCell(sheet, row, col)).trim();
	if (!text || column.name === text) return;
	const oldName = column.name;
	const others = table.columns.filter((entry) => entry !== column).map((entry) => entry.name);
	const newName = uniqueHeaders([...others, text]).at(-1)!;
	column.name = newName;
	if (newName !== text) writeValue(sheet, row, col, newName);
	// A single-cell edit can reuse history's fresh formula snapshot, including its edited cell.
	const index = ctx.workbook.sheets.indexOf(sheet);
	const cells =
		formulaCells &&
		(formulaCells.some((cell) => cell.sheet === index && cell.row === row && cell.col === col)
			? formulaCells
			: [...formulaCells, { sheet: index, row, col }]);
	rewriteFormulas(
		ctx.workbook,
		(formula, formulaSheet, at) =>
			renameTableColumnInFormula(
				formula,
				table,
				oldName,
				newName,
				formulaSheet === sheet.name && !!at && rangeContains(table.range, at),
			),
		cells,
	);
}

/**
 * Undo scopes for writing to cells, including workbook references when a table header changes.
 * `parts` adds other sheet properties the edit changes.
 */
export function writeScopes(
	sheet: Worksheet,
	index: number,
	range: CellRange,
	parts: SheetPart[] = [],
): EditScope[] {
	const r = normalizeRange(range);
	const touchesHeader = sheet.tables.some(
		(t) =>
			t.headerRow &&
			rangesIntersect(
				r,
				cellRange(t.range.start.row, t.range.start.col, t.range.start.row, t.range.end.col),
			),
	);
	// Header changes can rewrite formulas and metadata on every sheet.
	if (touchesHeader) return [{ kind: 'refs' }, { kind: 'cells', sheet: index, ranges: [r] }];
	const scopes: EditScope[] = [{ kind: 'cells', sheet: index, ranges: [r] }];
	if (
		sheet.tables.some(
			(t) =>
				t.totalsRow &&
				rangesIntersect(
					r,
					cellRange(t.range.end.row, t.range.start.col, t.range.end.row, t.range.end.col),
				),
		)
	)
		parts = [...parts, 'tables'];
	if (parts.length) scopes.push({ kind: 'parts', sheet: index, parts });
	return scopes;
}

/** The single undo scope of {@link writeScopes}, kept for callers that want one. */
export function writeScope(sheet: Worksheet, index: number, range: CellRange): EditScope {
	const scopes = writeScopes(sheet, index, range);
	if (scopes.some((scope) => scope.kind === 'refs')) return { kind: 'workbook' };
	return scopes.length === 1 && scopes[0] ? scopes[0] : { kind: 'sheet', sheet: index };
}

/** Writes typed text into a cell without opening an undo step (shared by paste and replace). */
export function writeInput(
	ctx: EditContext,
	sheet: Worksheet,
	row: number,
	col: number,
	text: string,
): void {
	const { workbook } = ctx;
	const existing = getCell(sheet, row, col);
	const format = styleAt(workbook, existing?.styleId ?? baseStyleId(sheet, row, col)).numFmt;
	if (text === '') {
		if (existing) clearContents(existing);
		pruneCell(sheet, row, col);
		return;
	}
	const cell = ensureCell(sheet, row, col);
	clearContents(cell);
	if (format === '@') {
		cell.value = text;
		return;
	}
	const parsed = parseCellInput(text, { date1904: workbook.date1904 });
	if (parsed.formula !== undefined) cell.formula = parsed.formula;
	else cell.value = parsed.value;
	if (parsed.numFmt && format === 'General')
		cell.styleId = applyStylePatch(workbook, cell.styleId, { numFmt: parsed.numFmt });
}

/** Writes a value into a cell (no parsing) without opening an undo step. */
export function writeValue(sheet: Worksheet, row: number, col: number, value: CellValue): void {
	if (value === null || value === '') {
		const existing = getCell(sheet, row, col);
		if (existing) clearContents(existing);
		pruneCell(sheet, row, col);
		return;
	}
	const cell = ensureCell(sheet, row, col);
	clearContents(cell);
	cell.value = value;
}

export function clearContents(cell: Cell): void {
	cell.value = null;
	delete cell.formula;
	delete cell.richText;
	// The guide reads the text it was stored with; a typed value has none.
	delete cell.phonetic;
	delete cell.valueMetadata;
	delete cell.inCellPicture;
	delete cell.arrayRange;
	delete cell.dynamicArray;
	delete cell.legacyFormula;
	// Whatever is written next is user data, not a dynamic-array result.
	delete (cell as { spillAnchor?: unknown }).spillAnchor;
}

/** In-cell text edits and Replace preserve the runs of untouched characters.
 * Pasting a new value and applying scenarios still use writeInput directly. */
export function editCellInput(
	ctx: EditContext,
	sheet: Worksheet,
	row: number,
	col: number,
	text: string,
	matched?: string,
): void {
	const original = getCell(sheet, row, col);
	if (
		!original ||
		original.formula !== undefined ||
		typeof original.value !== 'string' ||
		(matched !== undefined && original.value !== matched) ||
		(!original.richText && !original.phonetic)
	) {
		writeInput(ctx, sheet, row, col, text);
		return;
	}
	const before = { ...original };
	writeInput(ctx, sheet, row, col, text);
	const after = getCell(sheet, row, col);
	if (
		after &&
		after.formula === undefined &&
		typeof after.value === 'string' &&
		typeof before.value === 'string'
	)
		Object.assign(after, editedFormatting(before, before.value, after.value));
}

export function setCellInput(
	ctx: EditContext,
	s: number,
	row: number,
	col: number,
	text: string,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const range = cellRange(row, col);
	ctx.run(
		`Typing in ${formatAddress({ row, col })}`,
		'cells',
		writeScopes(sheet, s, range),
		(formulaCells) => {
			editCellInput(ctx, sheet, row, col, text);
			syncTableHeader(ctx, sheet, row, col, formulaCells);
		},
		{ sheet: s, ranges: [range] },
	);
}

export function setCellValue(
	ctx: EditContext,
	s: number,
	row: number,
	col: number,
	value: CellValue,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const range = cellRange(row, col);
	ctx.run(
		`Edit ${formatAddress({ row, col })}`,
		'cells',
		writeScopes(sheet, s, range),
		(formulaCells) => {
			writeValue(sheet, row, col, value);
			syncTableHeader(ctx, sheet, row, col, formulaCells);
		},
		{ sheet: s, ranges: [range] },
	);
}

export function setRangeValues(
	ctx: EditContext,
	s: number,
	at: CellAddress,
	values: CellValue[][],
): void {
	const sheet = sheetAt(ctx.workbook, s);
	// A loop, not a spread: a spread passes one argument per row and overflows on tall blocks.
	let width = 0;
	for (const row of values) width = Math.max(width, row.length);
	if (!values.length || !width) return;
	const range = cellRange(at.row, at.col, at.row + values.length - 1, at.col + width - 1);
	ctx.run(
		'Edit cells',
		'cells',
		writeScopes(sheet, s, range),
		() => {
			values.forEach((rowValues, r) =>
				rowValues.forEach((value, c) => {
					writeValue(sheet, at.row + r, at.col + c, value);
					syncTableHeader(ctx, sheet, at.row + r, at.col + c);
				}),
			);
		},
		{ sheet: s, ranges: [range] },
	);
}

const CLEAR_LABELS: Record<ClearWhat, string> = {
	all: 'Clear all',
	contents: 'Clear contents',
	formats: 'Clear formats',
	comments: 'Clear comments',
	hyperlinks: 'Clear hyperlinks',
};

/** The sheet properties each kind of clear changes besides the cells. */
const CLEAR_PARTS: Record<ClearWhat, SheetPart[]> = {
	all: ['merges', 'conditionalFormats', 'comments', 'hyperlinks', 'dataTables'],
	contents: ['dataTables'],
	formats: ['merges', 'conditionalFormats'],
	comments: ['comments'],
	hyperlinks: ['hyperlinks'],
};

export function clearRange(ctx: EditContext, s: number, range: CellRange, what: ClearWhat): void {
	const sheet = sheetAt(ctx.workbook, s);
	const r = normalizeRange(range);
	const cellsChange = what === 'all' || what === 'contents' || what === 'formats';
	const scopes: EditScope[] = cellsChange
		? writeScopes(sheet, s, r, CLEAR_PARTS[what])
		: [{ kind: 'parts', sheet: s, parts: CLEAR_PARTS[what] }];
	ctx.run(
		CLEAR_LABELS[what],
		what === 'formats' ? 'format' : what === 'contents' || what === 'all' ? 'cells' : 'annotations',
		scopes,
		() => clearIn(ctx, sheet, r, what),
		{ sheet: s, ranges: [r] },
	);
}

/** Clears part of a range's content in place (no undo step). */
export function clearIn(ctx: EditContext, sheet: Worksheet, r: CellRange, what: ClearWhat): void {
	const positions: [number, number][] = [];
	forEachCellInRange(sheet, r, (_cell, row, col) => positions.push([row, col]));
	if (what === 'contents' || what === 'all' || what === 'formats') {
		for (const [row, col] of positions) {
			const cell = getCell(sheet, row, col);
			if (!cell) continue;
			if (what === 'all') deleteCell(sheet, row, col);
			else {
				if (what === 'contents') clearContents(cell);
				else delete cell.styleId;
				pruneCell(sheet, row, col);
			}
		}
		if (what === 'contents')
			for (const [row, col] of positions) syncTableHeader(ctx, sheet, row, col);
		if (what === 'all') for (const [row, col] of positions) syncTableTotal(sheet, row, col);
	}
	if ((what === 'all' || what === 'contents') && sheet.dataTables) {
		const kept = sheet.dataTables.filter(
			(t) => !(rangeContains(r, t.ref.start) && rangeContains(r, t.ref.end)),
		);
		if (kept.length) sheet.dataTables = kept;
		else delete sheet.dataTables;
	}
	if (what === 'all' || what === 'formats') {
		sheet.merges = sheet.merges.filter((m) => !rangesIntersect(m, r));
		// A rule is judged per cell by shifting its formula by the cell's offset from the first
		// range's start, so the ranges are trimmed and the formulas rebased, as the clipboard does.
		removeConditionalArea(sheet, r);
	}
	if (what === 'all' || what === 'comments')
		sheet.comments = sheet.comments.filter(
			(c) => !rangesIntersect(cellRange(c.address.row, c.address.col), r),
		);
	if (what === 'all' || what === 'hyperlinks')
		sheet.hyperlinks = sheet.hyperlinks.filter((h) => !rangesIntersect(h.range, r));
}
