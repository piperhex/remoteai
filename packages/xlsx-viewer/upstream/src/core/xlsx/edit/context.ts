import { MAX_COL, MAX_ROW, type CellRange, normalizeRange } from '../address';
import { getCell, putCell, usedRange } from '../cells';
import type { Cell, CellValue, DrawingObject, Workbook, Worksheet } from '../model';
import { isCellError } from '../model';
import type { CalcEngine, CellPosition } from './deps';
export { displayText } from '../display-text';
import type { CalcHint, EditScope, StepStructure } from './history';
import type { WorkbookChangeKind } from './types';

export interface RunInfo {
	sheet?: number;
	ranges?: CellRange[];
	structural?: StepStructure;
	/** Lets the calc engine follow this structural edit in place (see `CalcHint`). */
	calc?: CalcHint;
	/**
	 * A gesture's key: a step with the same key as the last one joins it, so a gesture dispatched
	 * as many edits (an eraser stroke) is one undo step.
	 */
	merge?: string;
}

/** What every command module receives from the session. */
export interface EditContext {
	readonly workbook: Workbook;
	readonly calc: CalcEngine;
	readonly arrays?: import('./array-areas').ArrayAreas;
	/** Base of new sheet names (see `EditSessionOptions.defaultSheetBase`). */
	defaultSheetBase?: string;
	/** The clock of edits that depend on today, such as dynamic PivotTable date filters. */
	now?: () => Date;
	/**
	 * Runs `fn` as one undoable step confined to `scopes`. A refs scope supplies formula positions
	 * captured before the edit; callers must also include any newly written formulas when rewriting.
	 */
	run<T>(
		label: string,
		kind: WorkbookChangeKind,
		scopes: EditScope[],
		fn: (formulaCells?: readonly CellPosition[]) => T,
		info?: RunInfo,
	): T;
}

export function sheetAt(workbook: Workbook, index: number): Worksheet {
	// `at` (not `[index]`) so no key can name a prototype property; it also takes negative
	// indexes from the end, which a sheet index never means, so those are refused first.
	const sheet = Number.isInteger(index) && index >= 0 ? workbook.sheets.at(index) : undefined;
	if (!sheet) throw new RangeError(`No sheet at index ${index}`);
	return sheet;
}

/** The drawing at `index` on sheet `s`, read like {@link sheetAt} so no key names a prototype property. */
export function sheetDrawingAt(
	workbook: Workbook,
	s: number,
	index: number,
): DrawingObject | undefined {
	const { drawings } = sheetAt(workbook, s);
	return Number.isInteger(index) && index >= 0 ? drawings.at(index) : undefined;
}

/** The style a new cell at a position inherits: the row's format, else the column's. */
export function baseStyleId(sheet: Worksheet, row: number, col: number): number | undefined {
	const rowStyle = sheet.rowInfo.get(row)?.styleId;
	if (rowStyle) return rowStyle;
	const column = sheet.columns.find((c) => col >= c.min && col <= c.max);
	return column?.styleId || undefined;
}

/** The stored cell at a position, created (with the inherited format) when missing. */
export function ensureCell(sheet: Worksheet, row: number, col: number): Cell {
	const existing = getCell(sheet, row, col);
	if (existing) return existing;
	const cell: Cell = { value: null };
	const styleId = baseStyleId(sheet, row, col);
	if (styleId) cell.styleId = styleId;
	putCell(sheet, row, col, cell);
	return cell;
}

/** Whether a range covers whole columns (every row) or whole rows (every column). */
export const isWholeColumns = (range: CellRange): boolean =>
	range.start.row === 0 && range.end.row >= MAX_ROW;
export const isWholeRows = (range: CellRange): boolean =>
	range.start.col === 0 && range.end.col >= MAX_COL;

/**
 * Clips a range to the sheet's used area so commands over whole rows or columns visit only the
 * stored cells instead of millions of empty positions. Returns undefined when nothing remains.
 */
export function clipToUsed(sheet: Worksheet, range: CellRange): CellRange | undefined {
	const r = normalizeRange(range);
	const used = usedRange(sheet);
	if (!used) return undefined;
	const start = {
		row: Math.max(r.start.row, used.start.row),
		col: Math.max(r.start.col, used.start.col),
	};
	const end = { row: Math.min(r.end.row, used.end.row), col: Math.min(r.end.col, used.end.col) };
	return start.row > end.row || start.col > end.col ? undefined : { start, end };
}

/** Largest number of positions a command visits one by one before clipping to the used area. */
const DENSE_LIMIT = 250_000;

/** Visits every position of a range (clipped to the used area when the range is huge). */
export function forEachPosition(
	sheet: Worksheet,
	range: CellRange,
	visit: (row: number, col: number) => void,
): void {
	let r: CellRange | undefined = normalizeRange(range);
	const size = (r.end.row - r.start.row + 1) * (r.end.col - r.start.col + 1);
	if (size > DENSE_LIMIT) r = clipToUsed(sheet, r);
	if (!r) return;
	for (let row = r.start.row; row <= r.end.row; row++)
		for (let col = r.start.col; col <= r.end.col; col++) visit(row, col);
}

/** What the user typed for a cell, as the formula bar shows it. */
export function inputText(cell: Cell | undefined): string {
	if (!cell) return '';
	if (cell.formula !== undefined) return `=${cell.formula}`;
	return rawText(cell.value);
}

export function rawText(value: CellValue): string {
	if (value === null) return '';
	if (isCellError(value)) return value.error;
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
	return String(value);
}

/** Drops a cell when it carries nothing worth keeping. */
export function pruneCell(sheet: Worksheet, row: number, col: number): void {
	const cell = getCell(sheet, row, col);
	if (!cell) return;
	if (cell.value === null && cell.formula === undefined && !cell.styleId && !cell.richText) {
		const cells = sheet.rows.get(row);
		cells?.delete(col);
		if (cells && cells.size === 0) sheet.rows.delete(row);
	}
}
