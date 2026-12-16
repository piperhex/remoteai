import type { CellAddress, CellRange } from './address';
import type { Cell, CellValue, Worksheet } from './model';

/** The cell at a position, or `undefined` for an empty one. */
export const getCell = (sheet: Worksheet, row: number, col: number): Cell | undefined =>
	sheet.rows.get(row)?.get(col);

export const getCellAt = (sheet: Worksheet, address: CellAddress): Cell | undefined =>
	getCell(sheet, address.row, address.col);

/** A cell's value; empty cells are `null`. */
export const getValue = (sheet: Worksheet, row: number, col: number): CellValue =>
	getCell(sheet, row, col)?.value ?? null;

/** Stores `cell` at a position, replacing what was there. */
export function putCell(sheet: Worksheet, row: number, col: number, cell: Cell): void {
	let cells = sheet.rows.get(row);
	if (!cells) {
		cells = new Map();
		sheet.rows.set(row, cells);
	}
	cells.set(col, cell);
}

/** Removes the cell at a position; empty rows are dropped from the map. */
export function deleteCell(sheet: Worksheet, row: number, col: number): void {
	const cells = sheet.rows.get(row);
	if (!cells) return;
	cells.delete(col);
	if (cells.size === 0) sheet.rows.delete(row);
}

/** Whether a cell holds nothing worth saving (no value, no formula, default style). */
export const isEmptyCell = (cell: Cell | undefined): boolean =>
	!cell || (cell.value === null && !cell.formula && !cell.styleId && !cell.richText);

/** Whether a map's numeric keys are already in strictly ascending insertion order. */
function isAscendingKeys(map: ReadonlyMap<number, unknown>): boolean {
	let prev = -Infinity;
	for (const key of map.keys()) {
		if (key < prev) return false;
		prev = key;
	}
	return true;
}

/** Visits every stored cell in row-major order. */
export function forEachCell(
	sheet: Worksheet,
	visit: (cell: Cell, row: number, col: number) => void,
): void {
	const visitRow = (row: number, cells: ReadonlyMap<number, Cell>): void => {
		if (isAscendingKeys(cells)) {
			for (const [col, cell] of cells) visit(cell, row, col);
			return;
		}
		for (const col of [...cells.keys()].sort((a, b) => a - b)) {
			const cell = cells.get(col);
			if (cell) visit(cell, row, col);
		}
	};
	if (isAscendingKeys(sheet.rows)) {
		for (const [row, cells] of sheet.rows) visitRow(row, cells);
		return;
	}
	for (const row of [...sheet.rows.keys()].sort((a, b) => a - b)) {
		const cells = sheet.rows.get(row);
		if (cells) visitRow(row, cells);
	}
}

/** The keys of `map` from `first` to `last` in order; undefined when probing each is cheaper. */
function sortedKeysBetween<V>(
	map: ReadonlyMap<number, V>,
	first: number,
	last: number,
): number[] | undefined {
	if (last - first < map.size * 2) return undefined;
	const keys: number[] = [];
	let ascending = true;
	for (const key of map.keys()) {
		if (key < first || key > last) continue;
		if (keys.length && key < (keys[keys.length - 1] as number)) ascending = false;
		keys.push(key);
	}
	// Rows are usually stored in order (a loaded sheet always is), so most lists need no sort.
	return ascending ? keys : keys.sort((a, b) => a - b);
}

/**
 * Visits stored cells inside a range, in row-major order. The cost follows the smaller of the
 * range and the sheet: a small range never looks at the sheet's other rows or columns.
 */
export function forEachCellInRange(
	sheet: Worksheet,
	range: CellRange,
	visit: (cell: Cell, row: number, col: number) => void,
): void {
	const { start, end } = range;
	const visitRow = (row: number): void => {
		const cells = sheet.rows.get(row);
		if (!cells) return;
		const cols = sortedKeysBetween(cells, start.col, end.col);
		if (cols) {
			for (const col of cols) {
				const cell = cells.get(col);
				if (cell) visit(cell, row, col);
			}
			return;
		}
		for (let col = start.col; col <= end.col; col++) {
			const cell = cells.get(col);
			if (cell) visit(cell, row, col);
		}
	};
	const rows = sortedKeysBetween(sheet.rows, start.row, end.row);
	if (rows) for (const row of rows) visitRow(row);
	else for (let row = start.row; row <= end.row; row++) visitRow(row);
}

/**
 * The used range: the smallest range holding every stored cell (`undefined` for an empty sheet).
 * Styled-but-empty cells count, matching Excel's `dimension`.
 */
export function usedRange(sheet: Worksheet): CellRange | undefined {
	let minRow = Infinity;
	let maxRow = -1;
	let minCol = Infinity;
	let maxCol = -1;
	for (const [row, cells] of sheet.rows) {
		if (cells.size === 0) continue;
		minRow = Math.min(minRow, row);
		maxRow = Math.max(maxRow, row);
		for (const col of cells.keys()) {
			minCol = Math.min(minCol, col);
			maxCol = Math.max(maxCol, col);
		}
	}
	if (maxRow < 0) return undefined;
	return { start: { row: minRow, col: minCol }, end: { row: maxRow, col: maxCol } };
}

/** The merged range a cell belongs to, if any. */
export function mergeAt(sheet: Worksheet, row: number, col: number): CellRange | undefined {
	return sheet.merges.find(
		(m) => row >= m.start.row && row <= m.end.row && col >= m.start.col && col <= m.end.col,
	);
}
