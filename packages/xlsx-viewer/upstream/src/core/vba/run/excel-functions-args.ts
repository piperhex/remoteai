import { MAX_COL, MAX_ROW } from '../../xlsx/address';
import { ERR, ErrorSignal, fail, type Scalar } from '../../xlsx/formula/values';
import type { RangeReferences } from './excel-range';
import { excelInput, excelValue, MAX_RANGE_ITEMS } from './excel-values';
import { VbaHostError } from './host-objects';
import type { VbaWireValue } from './wire';

export function scalar(value: VbaWireValue): Scalar {
	switch (value.t) {
		case 'currency':
			return Number(value.v) / 10000;
		case 'longlong':
			return Number(value.v);
		case 'decimal':
			return Number(value.v) / 10 ** value.s;
		case 'empty':
		case 'null':
		case 'missing':
			return 0;
		default:
			return excelInput(value);
	}
}

// Function arrays are column-major like the wire. Excel returns a single
// row as a 1-based vector, a column or rectangle as a 1-based matrix.
export interface Grid {
	readonly rows: number;
	readonly cols: number;
	readonly cells: readonly Scalar[];
}

export function functionArray(
	rows: number,
	cols: number,
	read: (row: number, col: number) => Scalar,
): VbaWireValue {
	if (rows * cols > MAX_RANGE_ITEMS) throw new VbaHostError(1004);
	const items: VbaWireValue[] = [];
	let chars = 0;
	for (let col = 0; col < cols; col++) {
		for (let row = 0; row < rows; row++) {
			const value = read(row, col);
			if (typeof value === 'string') chars += value.length;
			if (chars > 1_000_000) throw new VbaHostError(7);
			items.push(excelValue(value));
		}
	}
	return {
		t: 'array',
		bounds:
			rows === 1
				? [[1, cols]]
				: [
						[1, rows],
						[1, cols],
					],
		items,
	};
}

/** Every reference is a live Range issued by this workbook. Budget all
 * materialized arguments together, including a resized SUMIF sum_range. */
export class FunctionInputs {
	private remaining = MAX_RANGE_ITEMS;
	private chars = 0;

	constructor(readonly refs: RangeReferences) {}

	private reserve(count: number) {
		if (count < 1) fail(ERR.VALUE);
		this.remaining -= count;
		if (this.remaining < 0) throw new VbaHostError(1004);
	}

	private capture(value: Scalar) {
		if (typeof value === 'string') this.chars += value.length;
		if (this.chars > 1_000_000) throw new VbaHostError(7);
		return value;
	}

	range(value: VbaWireValue, resize?: Grid): Grid {
		if (value.t !== 'object') fail(ERR.VALUE);
		const { sheet, areas } = this.refs.reference(value);
		if (areas.length !== 1) fail(ERR.VALUE);
		const { start, end } = areas[0]!;
		const rows = resize?.rows ?? end.row - start.row + 1;
		const cols = resize?.cols ?? end.col - start.col + 1;
		if (start.row + rows > MAX_ROW + 1 || start.col + cols > MAX_COL + 1) fail(ERR.REF);
		this.reserve(rows * cols);
		const cells: Scalar[] = [];
		for (let col = 0; col < cols; col++)
			for (let row = 0; row < rows; row++)
				cells.push(this.capture(sheet.read(start.row + row, start.col + col)));
		return { rows, cols, cells };
	}

	grid(value: VbaWireValue): Grid {
		if (value.t === 'object') return this.range(value);
		if (value.t !== 'array') return { rows: 1, cols: 1, cells: [scalar(value)] };
		const [first, second] = value.bounds;
		if (!first || value.bounds.length > 2) throw new VbaHostError(1004);
		const rows = second ? first[1] - first[0] + 1 : 1;
		const cols = second ? second[1] - second[0] + 1 : first[1] - first[0] + 1;
		this.reserve(value.items.length);
		const cells = value.items.map((item) => {
			if (item.t === 'null' || item.t === 'missing') throw new VbaHostError(13);
			return this.capture(item.t === 'empty' ? '' : scalar(item));
		});
		return { rows, cols, cells };
	}

	value(arg: VbaWireValue | undefined, fallback: Scalar = 0): Scalar {
		if (!arg || arg.t === 'missing') return fallback;
		const grid = this.grid(arg);
		if (grid.cells.length !== 1) fail(ERR.VALUE);
		return grid.cells[0]!;
	}

	/** Repeat a lookup or criteria scan for array-valued keys. Bound the
	 * product, too, so a pair of small arrays cannot cause a large scan. */
	lift(args: readonly VbaWireValue[], evaluate: (keys: Scalar[]) => Scalar): VbaWireValue {
		const scanned = MAX_RANGE_ITEMS - this.remaining;
		const scannedChars = this.chars;
		const keys = args.map((arg) => this.grid(arg));
		const rows = Math.max(...keys.map((key) => key.rows));
		const cols = Math.max(...keys.map((key) => key.cols));
		if (rows === 1 && cols === 1 && !args.some((arg) => arg.t === 'array'))
			return excelValue(evaluate(keys.map((key) => key.cells[0]!)));
		const repeats = rows * cols - 1;
		if (repeats * scanned > this.remaining) throw new VbaHostError(1004);
		if (repeats * scannedChars + this.chars > 1_000_000) throw new VbaHostError(7);
		return functionArray(rows, cols, (row, col) => {
			try {
				return evaluate(
					keys.map((key) => {
						const r = key.rows === 1 ? 0 : row;
						const c = key.cols === 1 ? 0 : col;
						if (r >= key.rows || c >= key.cols) fail(ERR.NA);
						return key.cells[c * key.rows + r]!;
					}),
				);
			} catch (error) {
				if (error instanceof ErrorSignal) return error.value;
				throw error;
			}
		});
	}
}
