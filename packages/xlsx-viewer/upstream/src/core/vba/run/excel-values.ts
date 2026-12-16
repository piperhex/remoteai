import type { CellRange } from '../../xlsx/address';
import { cellError, type CellValue, type ErrorCode } from '../../xlsx/model';
import { VbaHostError } from './host-objects';
import { officeText } from './office';
import type { VbaWireValue } from './wire';

const MAX_TEXT = 32767;
export const MAX_RANGE_ITEMS = 4096;

/** Range handles may name a whole column. Materializing or changing its contents
 * still uses the original per-request limit, including reads of mixed properties. */
export function requireBoundedCells(area: CellRange): void {
	const rows = area.end.row - area.start.row + 1;
	const cols = area.end.col - area.start.col + 1;
	if (rows * cols > MAX_RANGE_ITEMS) throw new VbaHostError(1004);
}

const EXCEL_ERRORS = new Map<ErrorCode, number>([
	['#NULL!', 2000],
	['#DIV/0!', 2007],
	['#VALUE!', 2015],
	['#REF!', 2023],
	['#NAME?', 2029],
	['#NUM!', 2036],
	['#N/A', 2042],
	['#SPILL!', 2045],
	['#CALC!', 2050],
]);
const VBA_ERRORS = new Map(Array.from(EXCEL_ERRORS, ([code, number]) => [number, cellError(code)]));

export function excelValue(value: CellValue): VbaWireValue {
	if (typeof value === 'string') {
		if (value.length > MAX_TEXT) throw new VbaHostError(7);
		return officeText(value);
	}
	if (typeof value === 'number') return { t: 'double', v: value };
	if (typeof value === 'boolean') return { t: 'boolean', v: value };
	if (value === null) return { t: 'empty' };
	return { t: 'error', v: EXCEL_ERRORS.get(value.error) ?? 2015 };
}

export function excelInput(value: VbaWireValue): CellValue {
	switch (value.t) {
		case 'empty':
			return null;
		case 'string':
			if (value.v.length > MAX_TEXT) throw new VbaHostError(1004);
			return value.v;
		case 'boolean':
		case 'byte':
		case 'integer':
		case 'long':
		case 'single':
		case 'double':
		case 'date':
			return value.v;
		case 'error': {
			const cell = VBA_ERRORS.get(value.v);
			if (cell) return cell;
			throw new VbaHostError(13);
		}
		default:
			throw new VbaHostError(13);
	}
}

export function rangeValues(value: VbaWireValue, rows: number, cols: number): CellValue[][] {
	if (rows * cols > MAX_RANGE_ITEMS) throw new VbaHostError(1004);
	if (value.t !== 'array') {
		const cell = excelInput(value);
		if (typeof cell === 'string' && cell.length * rows * cols > 1_000_000)
			throw new VbaHostError(7);
		return Array.from({ length: rows }, () => Array<CellValue>(cols).fill(cell));
	}
	const [rowBounds, colBounds] = value.bounds;
	if (value.bounds.length !== 2 || !rowBounds || !colBounds)
		throw new VbaHostError(1004, 'Assign a two-dimensional array to the range.');
	const height = rowBounds[1] - rowBounds[0] + 1;
	const width = colBounds[1] - colBounds[0] + 1;
	let chars = 0;
	return Array.from({ length: rows }, (_, row) =>
		Array.from({ length: cols }, (_, col) => {
			const item = row < height && col < width ? value.items[col * height + row] : undefined;
			const cell = item ? excelInput(item) : cellError('#N/A');
			if (typeof cell === 'string') chars += cell.length;
			if (chars > 1_000_000) throw new VbaHostError(7);
			return cell;
		}),
	);
}

export function readRange(
	area: CellRange,
	read: (row: number, col: number) => CellValue,
): VbaWireValue {
	requireBoundedCells(area);
	const rows = area.end.row - area.start.row + 1;
	const cols = area.end.col - area.start.col + 1;
	if (rows * cols === 1) return excelValue(read(area.start.row, area.start.col));
	const items: VbaWireValue[] = [];
	let chars = 0;
	for (let col = area.start.col; col <= area.end.col; col++) {
		for (let row = area.start.row; row <= area.end.row; row++) {
			const value = excelValue(read(row, col));
			if (value.t === 'string') chars += value.v.length;
			if (chars > 1_000_000) throw new VbaHostError(7);
			items.push(value);
		}
	}
	return {
		t: 'array',
		bounds: [
			[1, rows],
			[1, cols],
		],
		items,
	};
}

/** Excel returns Null for a mixed range. Compare in place without copying cell strings. */
export function commonProperty(
	area: CellRange,
	read: (row: number, col: number) => string | boolean | number,
): VbaWireValue {
	requireBoundedCells(area);
	const first = read(area.start.row, area.start.col);
	for (let row = area.start.row; row <= area.end.row; row++)
		for (let col = area.start.col; col <= area.end.col; col++)
			if (read(row, col) !== first) return { t: 'null' };
	return typeof first === 'string' ? officeText(first) : excelValue(first);
}
