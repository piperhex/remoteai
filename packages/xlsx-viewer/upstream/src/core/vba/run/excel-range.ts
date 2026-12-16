import {
	columnIndex,
	columnLabel,
	MAX_COL,
	MAX_ROW,
	normalizeRange,
	parseRange,
	quoteSheetName,
	type CellAddress,
	type CellRange,
} from '../../xlsx/address';
import { formatR1C1Ref } from '../../xlsx/address-r1c1';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeIndex } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireValue } from './wire';

export type RangeUnit = 'cell' | 'row' | 'column';
type Argument = VbaWireValue | undefined;

const absent = (value: Argument) => !value || value.t === 'missing';
const index = (value: Argument, fallback: number) =>
	absent(value) ? fallback : officeIndex(value);

function column(value: Argument): number {
	if (value?.t !== 'string') return officeIndex(value);
	const col = columnIndex(value.v);
	if (col < 0 || col > MAX_COL) throw new VbaHostError(1004);
	return col + 1;
}

export const referenceStyles = { xlA1: 1, xlR1C1: -4150 };

function flag(value: Argument, fallback: boolean): boolean {
	if (absent(value)) return fallback;
	return value?.t === 'boolean' ? value.v : !!officeIndex(value);
}

export function rangeAddress(
	area: CellRange,
	rowAbsolute: Argument,
	colAbsolute: Argument,
	style: number = referenceStyles.xlA1,
	base: CellAddress = { row: 0, col: 0 },
): string {
	const rowAbs = flag(rowAbsolute, true);
	const colAbs = flag(colAbsolute, true);
	if (style === referenceStyles.xlR1C1) {
		const start = { ...area.start, rowAbs, colAbs };
		const end = { ...area.end, rowAbs, colAbs };
		const kind =
			start.row === 0 && end.row === MAX_ROW
				? 'cols'
				: start.col === 0 && end.col === MAX_COL
					? 'rows'
					: start.row === end.row && start.col === end.col
						? 'cell'
						: 'area';
		return formatR1C1Ref({ kind, start, end }, base);
	}
	if (style !== referenceStyles.xlA1) throw new VbaHostError(1004);
	const r = rowAbs ? '$' : '';
	const c = colAbs ? '$' : '';
	if (area.start.row === 0 && area.end.row === MAX_ROW)
		return `${c}${columnLabel(area.start.col)}:${c}${columnLabel(area.end.col)}`;
	if (area.start.col === 0 && area.end.col === MAX_COL)
		return `${r}${area.start.row + 1}:${r}${area.end.row + 1}`;
	const name = ({ row, col }: CellAddress) => `${c}${columnLabel(col)}${r}${row + 1}`;
	const start = name(area.start);
	const end = name(area.end);
	return start === end ? start : `${start}:${end}`;
}

/** A page-side reference, never an address supplied by the interpreter for another sheet. */
export class RangeReferences {
	readonly #areas = new WeakMap<object, { sheet: VbaWorksheetPort; areas: readonly CellRange[] }>();

	constructor(
		private readonly objects: VbaHostObjects,
		private readonly named?: (sheet: VbaWorksheetPort, name: string) => CellRange | undefined,
	) {}

	remember(key: object, sheet: VbaWorksheetPort, areas: readonly CellRange[]): void {
		this.#areas.set(key, { sheet, areas });
	}

	reference(value: Argument) {
		if (value?.t !== 'object' || !value.id) throw new VbaHostError(13);
		const key = this.objects.objectKey(value.id);
		const ref = key && this.#areas.get(key);
		if (!ref) throw new VbaHostError(1004);
		return ref;
	}

	address(
		sheet: VbaWorksheetPort,
		area: CellRange,
		workbook: () => string,
		[row, col, style, external, relative]: readonly VbaWireValue[],
	): string {
		const format = index(style, referenceStyles.xlA1);
		let base: CellAddress | undefined;
		if (format === referenceStyles.xlR1C1 && !absent(relative)) {
			if (relative?.t !== 'object') throw new VbaHostError(13);
			const { start, end } = this.#resolve(sheet, relative);
			if (start.row !== end.row || start.col !== end.col) throw new VbaHostError(1004);
			base = start;
		}
		const address = rangeAddress(area, row, col, format, base);
		if (!flag(external, false)) return address;
		const file = workbook().split(/[\\/]/).at(-1) ?? '';
		if (!file || /[[\]]/.test(file)) throw new VbaHostError(1004);
		const prefix = `[${file}]${sheet.name}`;
		const quoted =
			/^[\w.]+$/.test(file) && quoteSheetName(sheet.name) === sheet.name
				? prefix
				: quoteSheetName(prefix);
		return `${quoted}!${address}`;
	}

	#resolve(sheet: VbaWorksheetPort, value: Argument, origin?: CellAddress): CellRange {
		if (value?.t === 'string' && value.v.length <= 32) {
			const area = parseRange(value.v);
			if (area) {
				const { start, end } = normalizeRange(area);
				if (!origin) return { start, end };
				// Only A1 text is relative to a Range. A Range object already identifies
				// its worksheet cells, including the result of .Cells(row, column).
				const row = start.row === 0 && end.row === MAX_ROW ? 0 : origin.row;
				const col = start.col === 0 && end.col === MAX_COL ? 0 : origin.col;
				return new ExcelArea({
					start: { row: start.row + row, col: start.col + col },
					end: { row: end.row + row, col: end.col + col },
				}).area;
			}
		}
		if (value?.t === 'string') {
			const named = this.named?.(sheet, value.v.trim());
			if (named) return named;
		}
		if (value?.t === 'object' && value.id) {
			const ref = this.reference(value);
			if (ref.areas.length === 1 && (ref.sheet.identity ?? ref.sheet) === (sheet.identity ?? sheet))
				return ref.areas[0]!;
		}
		throw new VbaHostError(1004);
	}

	resolve(
		sheet: VbaWorksheetPort,
		first: Argument,
		second: Argument,
		origin?: CellAddress,
	): CellRange {
		const a = this.#resolve(sheet, first, origin);
		if (absent(second)) return a;
		const b = this.#resolve(sheet, second, origin);
		return {
			start: { row: Math.min(a.start.row, b.start.row), col: Math.min(a.start.col, b.start.col) },
			end: { row: Math.max(a.end.row, b.end.row), col: Math.max(a.end.col, b.end.col) },
		};
	}
}

/** A Range of entire local rows or columns enumerates bands. Cells enumerate in row order.
 * Indexing may go beyond the current rectangle, but never beyond the worksheet. */
export class ExcelArea {
	readonly rows: number;
	readonly cols: number;
	readonly count: number;

	constructor(
		readonly area: CellRange,
		readonly unit: RangeUnit = 'cell',
	) {
		const { start, end } = area;
		this.rows = end.row - start.row + 1;
		this.cols = end.col - start.col + 1;
		if (
			![start.row, start.col, end.row, end.col].every(Number.isInteger) ||
			start.row < 0 ||
			start.col < 0 ||
			end.row > MAX_ROW ||
			end.col > MAX_COL ||
			this.rows < 1 ||
			this.cols < 1
		)
			throw new VbaHostError(1004);
		this.count = unit === 'row' ? this.rows : unit === 'column' ? this.cols : this.rows * this.cols;
	}

	entire(unit: 'row' | 'column'): CellRange {
		const { start, end } = this.area;
		return unit === 'row'
			? { start: { row: start.row, col: 0 }, end: { row: end.row, col: MAX_COL } }
			: { start: { row: 0, col: start.col }, end: { row: MAX_ROW, col: end.col } };
	}

	item(first: Argument, second: Argument, unit = this.unit): CellRange {
		const { start, end } = this.area;
		if (unit !== 'cell' && !absent(second)) throw new VbaHostError(1004);
		const offset = (unit === 'column' ? column(first) : officeIndex(first)) - 1;
		if (unit === 'row') {
			const row = start.row + offset;
			return { start: { ...start, row }, end: { ...end, row } };
		}
		if (unit === 'column') {
			const col = start.col + offset;
			return { start: { ...start, col }, end: { ...end, col } };
		}
		const row = start.row + (absent(second) ? Math.floor(offset / this.cols) : offset);
		const col =
			start.col +
			(absent(second) ? offset - Math.floor(offset / this.cols) * this.cols : column(second) - 1);
		return { start: { row, col }, end: { row, col } };
	}

	offset(row: Argument, col: Argument): CellRange {
		const shift = (cell: CellAddress) => ({
			row: cell.row + index(row, 0),
			col: cell.col + index(col, 0),
		});
		return { start: shift(this.area.start), end: shift(this.area.end) };
	}

	resize(rows: Argument, cols: Argument): CellRange {
		const { start } = this.area;
		return {
			start,
			end: {
				row: start.row + index(rows, this.rows) - 1,
				col: start.col + index(cols, this.cols) - 1,
			},
		};
	}
}

export function worksheetArea(unit: RangeUnit, first: Argument, second?: Argument): CellRange {
	const area = { start: { row: 0, col: 0 }, end: { row: MAX_ROW, col: MAX_COL } };
	if (absent(first) && absent(second)) return area;
	if (unit !== 'cell' && first?.t === 'string' && first.v.length <= 20 && absent(second)) {
		const text = first.v.trim();
		const bands = parseRange(text.includes(':') ? text : `${text}:${text}`);
		if (
			bands &&
			(unit === 'row'
				? bands.start.col === 0 && bands.end.col === MAX_COL
				: bands.start.row === 0 && bands.end.row === MAX_ROW)
		)
			return bands;
		throw new VbaHostError(1004);
	}
	return new ExcelArea(area, unit).item(first, second);
}
