// Equality and numeric range indexes for criteria over ranges many formulas share:
// SUMIFS/COUNTIFS filled down a column queries the same cached block repeatedly, so equality
// criteria share sorted posting lists and numeric inequalities share a sorted Float64Array index
// with lazy prefix/suffix sums for O(log N) single-criterion aggregations.
import { compareNumbers } from '../coerce';
import { round15, parseNumberText } from '../text-number';
import type { Matrix, Scalar } from '../values';
import { textKey } from '../text-compare';
import { hasCriteriaWildcards } from './helpers';

const eqUses = new WeakMap<Matrix, number>();
const eqIndexes = new WeakMap<Matrix, Map<string, number[]>>();

const numUses = new WeakMap<Matrix, number>();
const numIndexes = new WeakMap<Matrix, NumericIndex>();

export type NumericOp = '<' | '<=' | '>' | '>=';

export interface NumericComparison {
	readonly op: NumericOp;
	readonly value: number;
}

/** Prefix and suffix running sums/counts aligned with a {@link NumericIndex}'s sorted order. */
export interface TargetPrefixSums {
	readonly prefixSum: Float64Array;
	readonly prefixMaxAbs: Float64Array;
	readonly prefixCount: Int32Array;
	readonly suffixSum: Float64Array;
	readonly suffixMaxAbs: Float64Array;
	readonly suffixCount: Int32Array;
}

/** Sorted numeric cells of one cached {@link Matrix}, with lazy per-target prefix/suffix sums. */
export interface NumericIndex {
	readonly values: Float64Array;
	readonly positions: Int32Array;
	readonly length: number;
	readonly prefixUses: WeakMap<Matrix, number>;
	readonly prefixes: WeakMap<Matrix, TargetPrefixSums | null>;
}

const numberKey = (n: number): string => `n${round15(n)}`;

/**
 * The key of an equality criterion (`7`, `"apple"`, `"=12"`), or `undefined` for criteria that
 * are not a plain match (comparisons, wildcards, blanks, logicals, errors).
 */
export function equalityKey(criteria: Scalar): string | undefined {
	if (typeof criteria === 'number') return numberKey(criteria);
	if (typeof criteria !== 'string') return undefined;
	const text = criteria.startsWith('=') ? criteria.slice(1) : criteria;
	if (text === '') return undefined;
	const first = text.charCodeAt(0);
	if (first === 60 /* < */ || first === 62 /* > */ || first === 35 /* # */) return undefined;
	if (hasCriteriaWildcards(text)) return undefined;
	const upper = text.toUpperCase();
	if (upper === 'TRUE' || upper === 'FALSE') return undefined;
	const n = parseNumberText(text);
	return n !== undefined ? numberKey(n) : `s${textKey(text)}`;
}

/** Parses a numeric inequality criterion (`">5"`, `"<=10.5"`), or `undefined` otherwise. */
export function parseNumericComparison(criteria: Scalar): NumericComparison | undefined {
	if (typeof criteria !== 'string' || criteria.length < 2) return undefined;
	const c0 = criteria.charCodeAt(0);
	if (c0 !== 60 /* < */ && c0 !== 62 /* > */) return undefined;
	const c1 = criteria.charCodeAt(1);
	let op: NumericOp;
	let rest: string;
	if (c0 === 60) {
		if (c1 === 62 /* > */) return undefined; // <> is inequality, not an ordered range
		if (c1 === 61 /* = */) {
			op = '<=';
			rest = criteria.slice(2);
		} else {
			op = '<';
			rest = criteria.slice(1);
		}
	} else if (c1 === 61 /* = */) {
		op = '>=';
		rest = criteria.slice(2);
	} else {
		op = '>';
		rest = criteria.slice(1);
	}
	const n = parseNumberText(rest);
	return n !== undefined ? { op, value: n } : undefined;
}

/** The keys a cell value matches: numbers by value, text by lower case and as a number. */
function valueKeys(value: Scalar, out: string[]): void {
	out.length = 0;
	if (typeof value === 'number') out.push(numberKey(value));
	else if (typeof value === 'string') {
		out.push(`s${textKey(value)}`);
		const n = parseNumberText(value);
		if (n !== undefined) out.push(numberKey(n));
	}
}

/**
 * Row-major positions in `block` whose value matches `key`, once the block has been searched
 * before (a block read once is cheaper to scan than to index). `undefined` means "scan".
 */
export function positionsOf(block: Matrix, key: string): number[] | undefined {
	let index = eqIndexes.get(block);
	if (!index) {
		const count = (eqUses.get(block) ?? 0) + 1;
		eqUses.set(block, count);
		if (count < 2 || block.isPadded) return undefined;
		index = new Map();
		const keys: string[] = [];
		const cols = block.cols;
		for (let r = 0; r < block.rows; r++) {
			for (let c = 0; c < cols; c++) {
				valueKeys(block.get(r, c), keys);
				for (let k = 0; k < keys.length; k++) {
					const keyStr = keys[k]!;
					const list = index.get(keyStr);
					if (list) list.push(r * cols + c);
					else index.set(keyStr, [r * cols + c]);
				}
			}
		}
		eqIndexes.set(block, index);
	}
	return index.get(key) ?? [];
}

/** Lazily builds a sorted numeric index for `block` after 2 inequality uses. */
export function numericIndexOf(block: Matrix): NumericIndex | undefined {
	let index = numIndexes.get(block);
	if (index) return index;
	const count = (numUses.get(block) ?? 0) + 1;
	numUses.set(block, count);
	if (count < 2 || block.isPadded) return undefined;

	const cols = block.cols;
	const rows = block.rows;
	const pairs: number[] = [];
	// Count numeric entries first so we sort compact index arrays with zero per-item objects.
	let numCount = 0;
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			if (typeof block.get(r, c) === 'number') numCount++;
		}
	}
	const rawVals = new Float64Array(numCount);
	const rawPos = new Int32Array(numCount);
	let idx = 0;
	for (let r = 0; r < rows; r++) {
		for (let c = 0; c < cols; c++) {
			const v = block.get(r, c);
			if (typeof v === 'number') {
				rawVals[idx] = v;
				rawPos[idx] = r * cols + c;
				pairs.push(idx);
				idx++;
			}
		}
	}
	pairs.sort((a, b) => {
		const diff = rawVals[a]! - rawVals[b]!;
		return diff !== 0 ? diff : rawPos[a]! - rawPos[b]!;
	});
	const values = new Float64Array(numCount);
	const positions = new Int32Array(numCount);
	for (let i = 0; i < numCount; i++) {
		const src = pairs[i]!;
		values[i] = rawVals[src]!;
		positions[i] = rawPos[src]!;
	}
	index = {
		values,
		positions,
		length: numCount,
		prefixUses: new WeakMap(),
		prefixes: new WeakMap(),
	};
	numIndexes.set(block, index);
	return index;
}

/** First index in `values` where `compareNumbers(values[i], target) >= 0`. */
function lowerBound(values: Float64Array, target: number): number {
	let lo = 0;
	let hi = values.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (compareNumbers(values[mid]!, target) < 0) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** First index in `values` where `compareNumbers(values[i], target) > 0`. */
function upperBound(values: Float64Array, target: number): number {
	let lo = 0;
	let hi = values.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (compareNumbers(values[mid]!, target) <= 0) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** Returns `[lo, hi)` bounds within `index` that satisfy `cmp`. */
export function numericBounds(
	index: NumericIndex,
	cmp: NumericComparison,
): { lo: number; hi: number } {
	const n = index.length;
	switch (cmp.op) {
		case '<':
			return { lo: 0, hi: lowerBound(index.values, cmp.value) };
		case '<=':
			return { lo: 0, hi: upperBound(index.values, cmp.value) };
		case '>':
			return { lo: upperBound(index.values, cmp.value), hi: n };
		case '>=':
			return { lo: lowerBound(index.values, cmp.value), hi: n };
	}
}

/** Lazily builds prefix and suffix sums of `target` aligned with `index` after 2 uses. */
export function targetPrefixOf(
	index: NumericIndex,
	target: Matrix,
	cols: number,
): TargetPrefixSums | undefined {
	let cached = index.prefixes.get(target);
	if (cached !== undefined) return cached ?? undefined;
	const count = (index.prefixUses.get(target) ?? 0) + 1;
	index.prefixUses.set(target, count);
	if (count < 2 || index.length < 32) return undefined;

	const n = index.length;
	const positions = index.positions;
	const prefixSum = new Float64Array(n + 1);
	const prefixMaxAbs = new Float64Array(n + 1);
	const prefixCount = new Int32Array(n + 1);
	const suffixSum = new Float64Array(n + 1);
	const suffixMaxAbs = new Float64Array(n + 1);
	const suffixCount = new Int32Array(n + 1);

	let pSum = 0;
	let pMax = 0;
	let pCnt = 0;
	let magnitude = 0;
	for (let i = 0; i < n; i++) {
		const pos = positions[i]!;
		const r = cols === 1 ? pos : Math.floor(pos / cols);
		const c = cols === 1 ? 0 : pos - r * cols;
		const v = target.get(r, c);
		if (typeof v === 'number') {
			const abs = Math.abs(v);
			magnitude += abs;
			// Sorting the addends must not change the result relative to a row-major scan.
			if (!Number.isSafeInteger(v) || !Number.isSafeInteger(magnitude)) {
				index.prefixes.set(target, null);
				return undefined;
			}
			pSum += v;
			if (abs > pMax) pMax = abs;
			pCnt++;
		}
		prefixSum[i + 1] = pSum;
		prefixMaxAbs[i + 1] = pMax;
		prefixCount[i + 1] = pCnt;
	}

	let sSum = 0;
	let sMax = 0;
	let sCnt = 0;
	for (let i = n - 1; i >= 0; i--) {
		const pos = positions[i]!;
		const r = cols === 1 ? pos : Math.floor(pos / cols);
		const c = cols === 1 ? 0 : pos - r * cols;
		const v = target.get(r, c);
		if (typeof v === 'number') {
			sSum += v;
			const abs = Math.abs(v);
			if (abs > sMax) sMax = abs;
			sCnt++;
		}
		suffixSum[i] = sSum;
		suffixMaxAbs[i] = sMax;
		suffixCount[i] = sCnt;
	}

	cached = { prefixSum, prefixMaxAbs, prefixCount, suffixSum, suffixMaxAbs, suffixCount };
	index.prefixes.set(target, cached);
	return cached;
}

/** Galloping / binary search for `target` in sorted `arr` starting at `from`. */
function gallopSearch(arr: readonly number[], target: number, from: number): number {
	const len = arr.length;
	let lo = from;
	let step = 1;
	while (lo + step < len && arr[lo + step]! < target) {
		lo += step;
		step <<= 1;
	}
	let hi = Math.min(len, lo + step + 1);
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid]! < target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/**
 * Intersects two ascending sorted posting lists, calling `visit` on each common position.
 * Uses galloping search when sizes are skewed and tight two-pointer merge otherwise.
 */
export function forEachIntersectTwo(
	a: readonly number[],
	b: readonly number[],
	visit: (pos: number) => void,
): void {
	const small = a.length <= b.length ? a : b;
	const large = a.length <= b.length ? b : a;
	const sLen = small.length;
	const lLen = large.length;
	if (sLen === 0 || lLen === 0) return;

	if (lLen > sLen * 8) {
		let j = 0;
		for (let i = 0; i < sLen; i++) {
			const target = small[i]!;
			j = gallopSearch(large, target, j);
			if (j >= lLen) break;
			if (large[j] === target) {
				visit(target);
				j++;
			}
		}
		return;
	}

	let i = 0;
	let j = 0;
	while (i < sLen && j < lLen) {
		const va = small[i]!;
		const vb = large[j]!;
		if (va === vb) {
			visit(va);
			i++;
			j++;
		} else if (va < vb) {
			i++;
		} else {
			j++;
		}
	}
}

/** Intersects 2+ ascending sorted posting lists smallest-first into a new sorted array. */
export function intersectSortedLists(lists: readonly (readonly number[])[]): number[] {
	const sorted = [...lists].sort((x, y) => x.length - y.length);
	const first = sorted[0];
	if (!first || first.length === 0) return [];
	let current: number[] = [];
	forEachIntersectTwo(first, sorted[1]!, (pos) => current.push(pos));
	for (let k = 2; k < sorted.length && current.length > 0; k++) {
		const next: number[] = [];
		forEachIntersectTwo(current, sorted[k]!, (pos) => next.push(pos));
		current = next;
	}
	return current;
}
