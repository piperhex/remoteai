// Shared plumbing for SUMIF(S), COUNTIF(S), AVERAGEIF(S), MAXIFS and MINIFS.
import type { CellRange } from '../../address';
import type { CallContext } from '../context';
import { pick } from '../operators';
import {
	type Area,
	chargeWork,
	ERR,
	ErrorSignal,
	fail,
	LambdaValue,
	Matrix,
	RefValue,
	type Scalar,
	type Value,
} from '../values';
import {
	equalityKey,
	forEachIntersectTwo,
	intersectSortedLists,
	numericBounds,
	numericIndexOf,
	parseNumericComparison,
	positionsOf,
	targetPrefixOf,
	type NumericIndex,
} from './criteria-index';
import { makeCriteria, scalar } from './helpers';
import { CELL_TEST_WORK, linearScanWork } from './scan-work';

const CLIP = 100_000;
/** The lift work of SUMIF, COUNTIF and AVERAGEIF (range first, criterion second). */
export const criteriaLiftWork = (args: readonly Value[], ctx: CallContext): number =>
	liftedCallWork(ctx, [{ range: args[0] ?? null, criteria: args[1] ?? null }]);

/**
 * What one call of a lifted IFS function costs: an equality criterion on a reference is answered
 * from an index, any other criterion tests every scanned cell. Charged only when an array of
 * criteria repeats the call, the one way a single formula multiplies the scan.
 */
export function liftedCallWork(ctx: CallContext, pairs: readonly CriteriaPair[]): number {
	let work = 0;
	for (const pair of pairs) {
		const criteria = pair.criteria instanceof Matrix ? pair.criteria.get(0, 0) : pair.criteria;
		if (pair.range instanceof RefValue && equalityKey(scalar(criteria)) !== undefined)
			return pairs.length * CELL_TEST_WORK;
		work += linearScanWork(ctx, pair.range);
	}
	return work;
}

export interface CriteriaPair {
	range: Value;
	criteria: Value;
}

/** Cells matched by a set of criteria. */
export interface Matches {
	/** Values of the target (or the first range) where every criterion holds, in the stored part. */
	values: Scalar[];
	/** Matching cells past the sheet's used part: all blank, so they are counted without reading. */
	blankTail: number;
}

export type CriteriaAggregate = 'sum' | 'count' | 'average' | 'max' | 'min';

function areaOf(value: RefValue): Area {
	const area = value.areas[0];
	if (!area || value.areas.length !== 1) fail(ERR.VALUE);
	return area;
}

function shapeOf(value: Value): { rows: number; cols: number } {
	if (value instanceof RefValue) {
		const { start, end } = areaOf(value).range;
		return { rows: end.row - start.row + 1, cols: end.col - start.col + 1 };
	}
	if (value instanceof Matrix) return { rows: value.rows, cols: value.cols };
	return { rows: 1, cols: 1 };
}

/** The values of `rows` x `cols` cells from an area's top-left cell (cached during a recalc). */
function readBlock(ctx: CallContext, area: Area, rows: number, cols: number): Matrix {
	const { row, col } = area.range.start;
	const range: CellRange = {
		start: { row, col },
		end: { row: row + rows - 1, col: col + cols - 1 },
	};
	const host = ctx.frame.host;
	if (host.readBlock) return host.readBlock(area.sheet, range);
	return Matrix.build(rows, cols, (r, c) => ctx.readCell(area.sheet, row + r, col + c));
}

/**
 * Reads several range arguments with one shape. With `sameShape`, every argument must have the
 * first one's size (the IFS functions); otherwise later ranges are resized from their top-left
 * cell (SUMIF's sum_range). Whole-column references read only the used rows: `total` is the full
 * cell count and `block` the part read.
 */
function shapedMatrices(
	ctx: CallContext,
	values: Value[],
	sameShape: boolean,
): { matrices: Matrix[]; total: number; block: number } {
	let { rows, cols } = shapeOf(values[0] ?? null);
	if (sameShape) {
		for (const value of values) {
			const shape = shapeOf(value);
			if (shape.rows !== rows || shape.cols !== cols) fail(ERR.VALUE);
		}
	}
	const total = rows * cols;
	if (total > CLIP && values.every((v) => v instanceof RefValue)) {
		let maxRows = 1;
		let maxCols = 1;
		for (const value of values) {
			const area = areaOf(value as RefValue);
			const bounds = ctx.frame.host.bounds(area.sheet);
			maxRows = Math.max(maxRows, bounds.rows - area.range.start.row);
			maxCols = Math.max(maxCols, bounds.cols - area.range.start.col);
		}
		rows = Math.min(rows, maxRows);
		cols = Math.min(cols, maxCols);
	}
	const matrices = values.map((value) => {
		if (value instanceof RefValue) return readBlock(ctx, areaOf(value), rows, cols);
		if (value instanceof Matrix) return value;
		return new Matrix([[scalar(value)]]);
	});
	return { matrices, total, block: rows * cols };
}

interface Plan {
	readonly kind: 'empty' | 'eq' | 'numeric' | 'scan';
	readonly eqLists?: readonly (readonly number[])[];
	readonly numIndex?: NumericIndex;
	readonly numLo?: number;
	readonly numHi?: number;
	readonly uncoveredIndices: readonly number[];
	readonly hasAnyIndexed: boolean;
}

/**
 * Plans candidate generation across all criteria pairs:
 * 1. Collects ALL indexed equality posting lists (marking those criteria as already satisfied).
 * 2. When no equality list is available, collects sorted numeric range bounds (combining bounds
 *    on the same range block and picking the narrowest slice).
 * 3. Falls back to full block scan when no index is ready yet.
 */
function planCandidates(pairs: readonly CriteriaPair[], matrices: readonly Matrix[]): Plan {
	const first = matrices[0] as Matrix;
	const pairCount = pairs.length;
	const covered = new Uint8Array(pairCount);
	const eqLists: (readonly number[])[] = [];
	let hasAnyIndexed = false;

	for (let i = 0; i < pairCount; i++) {
		const m = matrices[i] as Matrix;
		if (!(pairs[i]?.range instanceof RefValue) || m.cols !== first.cols) continue;
		const key = equalityKey(scalar(pairs[i]?.criteria));
		if (key === undefined) continue;
		const found = positionsOf(m, key);
		if (found === undefined) continue;
		// Numeric keys round to Excel precision, but numeric text matches the exact parsed value.
		if (!key.startsWith('n')) covered[i] = 1;
		hasAnyIndexed = true;
		if (found.length === 0) {
			return { kind: 'empty', uncoveredIndices: [], hasAnyIndexed: true };
		}
		eqLists.push(found);
	}

	if (eqLists.length > 0) {
		const uncoveredIndices: number[] = [];
		for (let i = 0; i < pairCount; i++) if (!covered[i]) uncoveredIndices.push(i);
		return { kind: 'eq', eqLists, uncoveredIndices, hasAnyIndexed };
	}

	// No equality index ready: check numeric inequality criteria and combine bounds per Matrix.
	let bestIndex: NumericIndex | undefined;
	let bestLo = 0;
	let bestHi = Infinity;
	let bestCovered: number[] = [];
	const byMatrix = new Map<
		Matrix,
		{ index: NumericIndex; lo: number; hi: number; indices: number[] }
	>();

	for (let i = 0; i < pairCount; i++) {
		const m = matrices[i] as Matrix;
		if (!(pairs[i]?.range instanceof RefValue) || m.cols !== first.cols) continue;
		const cmp = parseNumericComparison(scalar(pairs[i]?.criteria));
		if (cmp === undefined) continue;
		const index = numericIndexOf(m);
		if (!index) continue;
		const bounds = numericBounds(index, cmp);
		let entry = byMatrix.get(m);
		if (!entry) {
			entry = { index, lo: bounds.lo, hi: bounds.hi, indices: [i] };
			byMatrix.set(m, entry);
		} else {
			if (bounds.lo > entry.lo) entry.lo = bounds.lo;
			if (bounds.hi < entry.hi) entry.hi = bounds.hi;
			entry.indices.push(i);
		}
		if (entry.lo >= entry.hi) {
			return { kind: 'empty', uncoveredIndices: [], hasAnyIndexed: true };
		}
	}

	for (const entry of byMatrix.values()) {
		const width = entry.hi - entry.lo;
		if (width < bestHi - bestLo) {
			bestIndex = entry.index;
			bestLo = entry.lo;
			bestHi = entry.hi;
			bestCovered = entry.indices;
		}
	}

	if (bestIndex) {
		for (let k = 0; k < bestCovered.length; k++) covered[bestCovered[k]!] = 1;
		const uncoveredIndices: number[] = [];
		for (let i = 0; i < pairCount; i++) if (!covered[i]) uncoveredIndices.push(i);
		return {
			kind: 'numeric',
			numIndex: bestIndex,
			numLo: bestLo,
			numHi: bestHi,
			uncoveredIndices,
			hasAnyIndexed: true,
		};
	}

	const uncoveredIndices: number[] = [];
	for (let i = 0; i < pairCount; i++) uncoveredIndices.push(i);
	return { kind: 'scan', uncoveredIndices, hasAnyIndexed: false };
}

/**
 * Streams matching target values directly through `visit` without allocating intermediate arrays.
 * Returns the number of blank-tail cells past the used range when `countBlankTail` is requested.
 */
function streamMatching(
	pairs: readonly CriteriaPair[],
	matrices: readonly Matrix[],
	total: number,
	block: number,
	countBlankTail: boolean,
	visit: (value: Scalar) => void,
): number {
	const first = matrices[0] as Matrix;
	const target = matrices[matrices.length - 1] as Matrix;
	const cols = first.cols;
	const plan = planCandidates(pairs, matrices);

	if (plan.kind === 'empty') return 0;

	const uncoveredIndices = plan.uncoveredIndices;
	const uncoveredCount = uncoveredIndices.length;
	const uncoveredTests: ((v: Scalar) => boolean)[] = [];
	const uncoveredMatrices: Matrix[] = [];
	for (let i = 0; i < uncoveredCount; i++) {
		const idx = uncoveredIndices[i]!;
		uncoveredTests.push(makeCriteria(scalar(pairs[idx]?.criteria)));
		uncoveredMatrices.push(matrices[idx] as Matrix);
	}

	const holdsUncovered = (r: number, c: number): boolean => {
		for (let i = 0; i < uncoveredCount; i++) {
			if (!uncoveredTests[i]!(uncoveredMatrices[i]!.get(r, c))) return false;
		}
		return true;
	};

	const emitPos = (pos: number): void => {
		const r = cols === 1 ? pos : Math.floor(pos / cols);
		const c = cols === 1 ? 0 : pos - r * cols;
		if (uncoveredCount === 0 || holdsUncovered(r, c)) visit(target.get(r, c));
	};

	if (plan.kind === 'eq') {
		const lists = plan.eqLists!;
		if (lists.length === 1) {
			const list = lists[0]!;
			for (let i = 0; i < list.length; i++) emitPos(list[i]!);
		} else if (lists.length === 2) {
			forEachIntersectTwo(lists[0]!, lists[1]!, emitPos);
		} else {
			const common = intersectSortedLists(lists);
			for (let i = 0; i < common.length; i++) emitPos(common[i]!);
		}
		// Equality criteria never match blank cells (null).
		return 0;
	}

	if (plan.kind === 'numeric') {
		const positions = plan.numIndex!.positions.slice(plan.numLo!, plan.numHi!).sort();
		for (const position of positions) emitPos(position);
		// Numeric inequality criteria never match blank cells (null).
		return 0;
	}

	for (let r = 0; r < first.rows; r++) {
		for (let c = 0; c < cols; c++) {
			if (holdsUncovered(r, c)) visit(target.get(r, c));
		}
	}

	if (countBlankTail && total > block) {
		for (let i = 0; i < uncoveredCount; i++) {
			if (!uncoveredTests[i]!(null)) return 0;
		}
		return total - block;
	}
	return 0;
}

/**
 * Streaming zero-allocation aggregation for SUMIF(S), COUNTIF(S), AVERAGEIF(S), MAXIFS, MINIFS.
 * Uses multi-criteria equality intersection, sorted numeric range binary search, and O(log N)
 * prefix/suffix sums when applicable.
 */
export function aggregateMatchingCells(
	ctx: CallContext,
	pairs: CriteriaPair[],
	target: Value | undefined,
	sameShape: boolean,
	kind: CriteriaAggregate,
): number {
	const ranges = pairs.map((p) => p.range);
	const { matrices, total, block } = shapedMatrices(
		ctx,
		target === undefined ? ranges : [...ranges, target],
		sameShape,
	);
	const first = matrices[0] as Matrix;
	const targetMatrix = matrices[matrices.length - 1] as Matrix;

	// Fast O(log N) path for fully covered numeric range criteria (e.g. SUMIFS/COUNTIFS/AVERAGEIFS with ">x").
	if (kind === 'count' || kind === 'sum' || kind === 'average') {
		const plan = planCandidates(pairs, matrices);
		if (plan.kind === 'empty') {
			return kind === 'average' ? fail(ERR.DIV0) : 0;
		}
		if (plan.kind === 'numeric' && plan.uncoveredIndices.length === 0) {
			const index = plan.numIndex!;
			const lo = plan.numLo!;
			const hi = plan.numHi!;
			if (kind === 'count') return hi - lo;
			if (lo === 0 || hi === index.length) {
				const ps = targetPrefixOf(index, targetMatrix, first.cols);
				if (ps) {
					const sumVal = lo === 0 ? ps.prefixSum[hi]! : ps.suffixSum[lo]!;
					const maxAbs = lo === 0 ? ps.prefixMaxAbs[hi]! : ps.suffixMaxAbs[lo]!;
					const cnt = lo === 0 ? ps.prefixCount[hi]! : ps.suffixCount[lo]!;
					const snapped = sumVal !== 0 && Math.abs(sumVal) <= maxAbs * 1e-15 ? 0 : sumVal;
					if (kind === 'sum') return snapped;
					if (cnt === 0) fail(ERR.DIV0);
					return snapped / cnt;
				}
			}
		}
		return aggregateWithPlan(pairs, matrices, total, block, plan, kind);
	}

	const plan = planCandidates(pairs, matrices);
	if (plan.kind === 'empty') return 0;
	return aggregateWithPlan(pairs, matrices, total, block, plan, kind);
}

function aggregateWithPlan(
	pairs: readonly CriteriaPair[],
	matrices: readonly Matrix[],
	total: number,
	block: number,
	plan: Plan,
	kind: CriteriaAggregate,
): number {
	const first = matrices[0] as Matrix;
	const target = matrices[matrices.length - 1] as Matrix;
	const cols = first.cols;

	const uncoveredIndices = plan.uncoveredIndices;
	const uncoveredCount = uncoveredIndices.length;
	const uncoveredTests: ((v: Scalar) => boolean)[] = [];
	const uncoveredMatrices: Matrix[] = [];
	for (let i = 0; i < uncoveredCount; i++) {
		const idx = uncoveredIndices[i]!;
		uncoveredTests.push(makeCriteria(scalar(pairs[idx]?.criteria)));
		uncoveredMatrices.push(matrices[idx] as Matrix);
	}

	const holdsUncovered = (r: number, c: number): boolean => {
		for (let i = 0; i < uncoveredCount; i++) {
			if (!uncoveredTests[i]!(uncoveredMatrices[i]!.get(r, c))) return false;
		}
		return true;
	};

	let sum = 0;
	let largest = 0;
	let count = 0;
	let best = kind === 'max' ? -Infinity : Infinity;
	let hasNum = false;

	const accept =
		kind === 'count'
			? (_v: Scalar): void => {
					count++;
				}
			: kind === 'sum'
				? (v: Scalar): void => {
						if (typeof v === 'number') {
							sum += v;
							const abs = Math.abs(v);
							if (abs > largest) largest = abs;
						}
					}
				: kind === 'average'
					? (v: Scalar): void => {
							if (typeof v === 'number') {
								sum += v;
								const abs = Math.abs(v);
								if (abs > largest) largest = abs;
								count++;
							}
						}
					: kind === 'max'
						? (v: Scalar): void => {
								if (typeof v === 'number') {
									if (!hasNum || v > best) best = v;
									hasNum = true;
								}
							}
						: (v: Scalar): void => {
								if (typeof v === 'number') {
									if (!hasNum || v < best) best = v;
									hasNum = true;
								}
							};

	const emitPos = (pos: number): void => {
		const r = cols === 1 ? pos : Math.floor(pos / cols);
		const c = cols === 1 ? 0 : pos - r * cols;
		if (uncoveredCount === 0 || holdsUncovered(r, c)) {
			if (kind === 'count') count++;
			else accept(target.get(r, c));
		}
	};

	if (plan.kind === 'eq') {
		const lists = plan.eqLists!;
		if (lists.length === 1) {
			const list = lists[0]!;
			if (kind === 'count' && uncoveredCount === 0) {
				return list.length;
			}
			for (let i = 0; i < list.length; i++) emitPos(list[i]!);
		} else if (lists.length === 2) {
			forEachIntersectTwo(lists[0]!, lists[1]!, emitPos);
		} else {
			const common = intersectSortedLists(lists);
			if (kind === 'count' && uncoveredCount === 0) {
				return common.length;
			}
			for (let i = 0; i < common.length; i++) emitPos(common[i]!);
		}
	} else if (plan.kind === 'numeric') {
		const positions = plan.numIndex!.positions;
		const lo = plan.numLo!;
		const hi = plan.numHi!;
		if (kind === 'sum' || kind === 'average') {
			for (const position of positions.slice(lo, hi).sort()) emitPos(position);
		} else {
			for (let i = lo; i < hi; i++) emitPos(positions[i]!);
		}
	} else {
		for (let r = 0; r < first.rows; r++) {
			for (let c = 0; c < cols; c++) {
				if (holdsUncovered(r, c)) {
					if (kind === 'count') count++;
					else accept(target.get(r, c));
				}
			}
		}
		if (kind === 'count' && total > block) {
			let allMatchNull = true;
			for (let i = 0; i < uncoveredCount; i++) {
				if (!uncoveredTests[i]!(null)) {
					allMatchNull = false;
					break;
				}
			}
			if (allMatchNull) count += total - block;
		}
	}

	if (kind === 'count') return count;
	if (kind === 'sum') return sum !== 0 && Math.abs(sum) <= largest * 1e-15 ? 0 : sum;
	if (kind === 'average') {
		if (count === 0) fail(ERR.DIV0);
		const snapped = sum !== 0 && Math.abs(sum) <= largest * 1e-15 ? 0 : sum;
		return snapped / count;
	}
	return hasNum ? best : 0;
}

/**
 * For `(range, criteria)` pairs with single criteria, the values of `target` (or of the first
 * range) at positions where every criterion holds, plus how many matching cells lie past the
 * used part of whole-column ranges.
 */
export function matchingCells(
	ctx: CallContext,
	pairs: CriteriaPair[],
	target: Value | undefined,
	sameShape: boolean,
): Matches {
	const ranges = pairs.map((p) => p.range);
	const { matrices, total, block } = shapedMatrices(
		ctx,
		target === undefined ? ranges : [...ranges, target],
		sameShape,
	);
	const out: Scalar[] = [];
	const blankTail = streamMatching(pairs, matrices, total, block, true, (v) => out.push(v));
	return { values: out, blankTail };
}

/** The matching values (see `matchingCells`); blanks past the used part add nothing to them. */
export const matchingValues = (
	ctx: CallContext,
	pairs: CriteriaPair[],
	target: Value | undefined,
	sameShape: boolean,
): Scalar[] => matchingCells(ctx, pairs, target, sameShape).values;

/** Splits trailing `(range, criteria)` argument pairs. */
export function criteriaPairs(args: Value[], from: number): CriteriaPair[] {
	if ((args.length - from) % 2 !== 0) fail(ERR.VALUE);
	const pairs: CriteriaPair[] = [];
	for (let i = from; i < args.length; i += 2) {
		pairs.push({ range: args[i] ?? null, criteria: args[i + 1] ?? null });
	}
	return pairs;
}

/** A criteria argument as one value, or as an array when it holds several. */
function criteriaValue(ctx: CallContext, value: Value): Scalar | Matrix {
	if (value instanceof LambdaValue) fail(ERR.CALC);
	let v: Value = value;
	if (v instanceof RefValue) {
		if (v.isCell()) return ctx.toScalar(v);
		v = ctx.toMatrix(v);
	}
	if (v instanceof Matrix) return v.rows === 1 && v.cols === 1 ? v.get(0, 0) : v;
	return v as Scalar;
}

/**
 * Runs an IFS function. An array (or multi-cell range) of criteria lifts the call like Excel:
 * the result is an array with one result per criterion, so SUM(COUNTIFS(B:B,{"a","b"})) adds
 * the counts of both.
 */
export function liftCriteria(
	ctx: CallContext,
	pairs: CriteriaPair[],
	fn: (pairs: CriteriaPair[]) => Value,
): Value {
	const resolved = pairs.map((p) => ({ range: p.range, criteria: criteriaValue(ctx, p.criteria) }));
	const arrays = resolved.map((p) => p.criteria).filter((c): c is Matrix => c instanceof Matrix);
	if (arrays.length === 0) return fn(resolved);
	let rows = 1;
	let cols = 1;
	for (const m of arrays) {
		rows = Math.max(rows, m.rows);
		cols = Math.max(cols, m.cols);
	}
	const at = (r: number, c: number): CriteriaPair[] =>
		resolved.map((p) => ({
			range: p.range,
			criteria: p.criteria instanceof Matrix ? pick(p.criteria, r, c) : p.criteria,
		}));
	// Every criterion repeats the call's scan: the whole lift is charged before any of it runs.
	let work = 0;
	for (let r = 0; r < rows; r++)
		for (let c = 0; c < cols; c++) work += liftedCallWork(ctx, at(r, c));
	chargeWork(work);
	return Matrix.build(rows, cols, (r, c) => {
		const one = at(r, c);
		try {
			const value = fn(one);
			return value instanceof Matrix ? value.get(0, 0) : scalar(value);
		} catch (e) {
			if (e instanceof ErrorSignal) return e.value;
			throw e;
		}
	});
}
