import type { CellValue, ConditionalOperator } from '../model';
import { isCellError } from '../model';

/** Excel's comparison order: numbers < text < booleans. Blank compares as 0 or "". */
function typeRank(value: CellValue): number {
	if (typeof value === 'number') return 0;
	if (typeof value === 'string') return 1;
	if (typeof value === 'boolean') return 2;
	return 3;
}

/** Compares two values the way Excel's `=`/`<` operators do (text case-insensitive). */
export function compareValues(a: CellValue, b: CellValue): number {
	let x = a;
	let y = b;
	if (x === null) x = typeof y === 'string' ? '' : typeof y === 'boolean' ? false : 0;
	if (y === null) y = typeof x === 'string' ? '' : typeof x === 'boolean' ? false : 0;
	const rx = typeRank(x);
	const ry = typeRank(y);
	if (rx !== ry) return rx - ry;
	if (typeof x === 'number' && typeof y === 'number') return x === y ? 0 : x < y ? -1 : 1;
	if (typeof x === 'string' && typeof y === 'string') {
		const lx = x.toLowerCase();
		const ly = y.toLowerCase();
		return lx === ly ? 0 : lx < ly ? -1 : 1;
	}
	if (typeof x === 'boolean' && typeof y === 'boolean') return Number(x) - Number(y);
	return 0;
}

/** Whether `value` satisfies a `cellIs` operator against the evaluated operands. */
export function testOperator(
	operator: ConditionalOperator,
	value: CellValue,
	a: CellValue,
	b: CellValue,
): boolean {
	if (isCellError(value) || isCellError(a)) return false;
	switch (operator) {
		case 'equal':
			return compareValues(value, a) === 0;
		case 'notEqual':
			return compareValues(value, a) !== 0;
		case 'greaterThan':
			return compareValues(value, a) > 0;
		case 'greaterThanOrEqual':
			return compareValues(value, a) >= 0;
		case 'lessThan':
			return compareValues(value, a) < 0;
		case 'lessThanOrEqual':
			return compareValues(value, a) <= 0;
		case 'between':
		case 'notBetween': {
			if (isCellError(b)) return false;
			const lo = compareValues(a, b) <= 0 ? a : b;
			const hi = lo === a ? b : a;
			const inside = compareValues(value, lo) >= 0 && compareValues(value, hi) <= 0;
			return operator === 'between' ? inside : !inside;
		}
	}
}

/** Truthiness of a formula result (`TRUE`, non-zero numbers; text and errors are false). */
export function isTruthy(value: CellValue): boolean {
	if (typeof value === 'boolean') return value;
	if (typeof value === 'number') return value !== 0;
	return false;
}

/** A value reduced to a key for duplicate detection (text case-insensitive). */
export function valueKey(value: CellValue): string | undefined {
	if (value === null || value === '') return undefined;
	if (typeof value === 'number') return `n:${value}`;
	if (typeof value === 'string') return `s:${value.toLowerCase()}`;
	if (typeof value === 'boolean') return `b:${value}`;
	return `e:${value.error}`;
}

/** `PERCENTILE.INC` over ascending `sorted` values; `p` is 0..1. */
export function percentile(sorted: readonly number[], p: number): number {
	if (sorted.length === 0) return 0;
	const rank = Math.max(0, Math.min(1, p)) * (sorted.length - 1);
	const lo = Math.floor(rank);
	const hi = Math.ceil(rank);
	const a = sorted[lo] ?? 0;
	const b = sorted[hi] ?? a;
	return a + (b - a) * (rank - lo);
}

/** Which part of {@link RangeStats} a caller has just paid for (work-count hook). */
export type StatsWork = 'scan' | 'sort' | 'counts';

/**
 * Statistics over the numeric cells of a conditional format's ranges. Each part is computed on
 * first use: min, max and average need one pass, `sorted` (top/bottom and percentiles) a sort
 * and `counts` (duplicate and unique values) a keyed tally, so a colour scale between min and max
 * never sorts or builds keys.
 */
export interface RangeStats {
	/** Numeric values ascending. */
	readonly sorted: number[];
	readonly min: number;
	readonly max: number;
	readonly average: number;
	readonly populationDeviation: number;
	/** Occurrences per {@link valueKey}. */
	readonly counts: Map<string, number>;
}

export function computeStats(
	values: readonly CellValue[],
	onWork?: (work: StatsWork) => void,
): RangeStats {
	let numbers: number[] | undefined;
	let min = 0;
	let max = 0;
	let average = 0;
	let deviation: number | undefined;
	let sorted: number[] | undefined;
	let counts: Map<string, number> | undefined;
	const scan = (): number[] => {
		if (numbers) return numbers;
		onWork?.('scan');
		numbers = [];
		let sum = 0;
		let lo = Infinity;
		let hi = -Infinity;
		for (let i = 0; i < values.length; i++) {
			const value = values[i];
			if (typeof value !== 'number' || !Number.isFinite(value)) continue;
			numbers.push(value);
			sum += value;
			if (value < lo) lo = value;
			if (value > hi) hi = value;
		}
		if (numbers.length) {
			min = lo;
			max = hi;
			average = sum / numbers.length;
		}
		return numbers;
	};
	return {
		get sorted() {
			if (!sorted) {
				const all = scan();
				onWork?.('sort');
				sorted = all.slice().sort((a, b) => a - b);
			}
			return sorted;
		},
		get min() {
			scan();
			return min;
		},
		get max() {
			scan();
			return max;
		},
		get average() {
			scan();
			return average;
		},
		get populationDeviation() {
			if (deviation === undefined) {
				const all = scan();
				let squared = 0;
				for (const value of all) squared += (value - average) ** 2;
				deviation = all.length ? Math.sqrt(squared / all.length) : 0;
			}
			return deviation;
		},
		get counts() {
			if (!counts) {
				onWork?.('counts');
				counts = new Map<string, number>();
				for (let i = 0; i < values.length; i++) {
					const key = valueKey(values[i] ?? null);
					if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
				}
			}
			return counts;
		},
	};
}

/** Text of a value as Excel's text rules see it. */
export function valueText(value: CellValue): string {
	if (value === null) return '';
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
	if (isCellError(value)) return value.error;
	return String(value);
}
