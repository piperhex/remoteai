import { MAX_COL, MAX_ROW, type CellAddress, type CellRange, rangesIntersect } from '../address';

export type Axis = 'row' | 'col';

/** An axis shift: `count` positive inserts before index `at`, negative deletes `-count` from `at`. */
export interface AxisShift {
	axis: Axis;
	at: number;
	count: number;
}

const axisMax = (axis: Axis): number => (axis === 'row' ? MAX_ROW : MAX_COL);

/**
 * Shifts a one-dimensional inclusive span. Inserting at the start moves the span; inserting inside
 * it widens it. Deleting trims it; a span deleted entirely returns undefined.
 */
export function shiftSpan(
	start: number,
	end: number,
	shift: AxisShift,
	keepGridEdge = true,
): { start: number; end: number } | undefined {
	const { at, count } = shift;
	const max = axisMax(shift.axis);
	if (count > 0) {
		if (start >= at) {
			if (start + count > max) return undefined;
			return { start: start + count, end: Math.min(max, end + count) };
		}
		if (end >= at) return { start, end: Math.min(max, end + count) };
		return { start, end };
	}
	const n = -count;
	const last = at + n - 1;
	if (start >= at && end <= last) return undefined;
	const s = start < at ? start : start > last ? start - n : at;
	// A span reaching the grid edge (a whole row or column reference) keeps reaching it.
	const e = keepGridEdge && end >= max ? max : end < at ? end : end > last ? end - n : at - 1;
	return s > e ? undefined : { start: s, end: e };
}

/** Shifts one index; undefined when it was deleted (or pushed off the grid). */
export function shiftIndex(index: number, shift: AxisShift): number | undefined {
	const { at, count } = shift;
	if (index < at) return index;
	if (count > 0) return index + count > axisMax(shift.axis) ? undefined : index + count;
	return index < at - count ? undefined : index + count;
}

/** Shifts an index, clamping deleted positions to the start of the deleted band (drawing anchors). */
export function shiftIndexClamped(index: number, shift: AxisShift): number {
	const moved = shiftIndex(index, shift);
	if (moved !== undefined) return moved;
	return shift.count > 0 ? axisMax(shift.axis) : shift.at;
}

export function shiftRange(range: CellRange, shift: AxisShift): CellRange | undefined {
	if (shift.axis === 'row') {
		const span = shiftSpan(range.start.row, range.end.row, shift);
		return (
			span && {
				start: { row: span.start, col: range.start.col },
				end: { row: span.end, col: range.end.col },
			}
		);
	}
	const span = shiftSpan(range.start.col, range.end.col, shift);
	return (
		span && {
			start: { row: range.start.row, col: span.start },
			end: { row: range.end.row, col: span.end },
		}
	);
}

export function shiftAddress(address: CellAddress, shift: AxisShift): CellAddress | undefined {
	const key = shift.axis === 'row' ? 'row' : 'col';
	const moved = shiftIndex(address[key], shift);
	return moved === undefined ? undefined : { ...address, [key]: moved };
}

/**
 * Shifts a range inside a band (only the cells between `lo` and `hi` on the other axis move, as an
 * insert-cells or delete-cells shift does). Ranges straddling the band edge stay where they are.
 */
export function shiftRangeInBand(
	range: CellRange,
	shift: AxisShift,
	lo: number,
	hi: number,
): CellRange | undefined {
	const other = shift.axis === 'row' ? 'col' : 'row';
	if (range.end[other] < lo || range.start[other] > hi) return range;
	if (range.start[other] >= lo && range.end[other] <= hi) return shiftRange(range, shift);
	return range;
}

/**
 * Moves a range that may straddle a band edge the way Excel moves a conditional-format or
 * data-validation range for Insert/Delete cells: the part inside the band and on the shifted
 * side of the shift position moves (and widens or shrinks) with the cells, the rest stays, so the
 * range splits into pieces. The pieces come in Excel's stored order (measured with
 * `scripts/office/xlsx/record-xlsx-structural-shifts.ps1`): what stays (above, below, left,
 * right), then the moved piece, which absorbs an adjacent kept piece of the same extent.
 * An empty result means every cell was deleted.
 */
export function splitRangeInBand(
	range: CellRange,
	shift: AxisShift,
	lo: number,
	hi: number,
	coverage: 'rule' | 'reference' = 'rule',
): CellRange[] {
	const other = shift.axis === 'row' ? 'col' : 'row';
	if (range.end[other] < lo || range.start[other] > hi) return [range];
	if (range.start[other] >= lo && range.end[other] <= hi) {
		const moved = shiftRange(range, shift);
		return moved ? [moved] : [];
	}
	// The far-edge exception belongs to conditional formats and validations.
	// Cell references lose the deleted portion even when deletion continues past it.
	if (coverage === 'rule' && shift.count < 0 && shift.at - shift.count - 1 > range.end[shift.axis])
		return [range];
	const zone: CellRange = {
		start: {
			...range.start,
			[other]: Math.max(range.start[other], lo),
			[shift.axis]: Math.max(range.start[shift.axis], shift.at),
		},
		end: { ...range.end, [other]: Math.min(range.end[other], hi) },
	};
	if (zone.start[shift.axis] > zone.end[shift.axis]) return [range];
	// Cells inserted inside the range take the rule too, so the moved part starts at the shift.
	const shifted = shiftRange(
		{ start: { ...zone.start, [shift.axis]: range.start[shift.axis] }, end: zone.end },
		shift,
	);
	const moved =
		shifted && shifted.end[shift.axis] >= shift.at
			? {
					start: { ...shifted.start, [shift.axis]: Math.max(shifted.start[shift.axis], shift.at) },
					end: shifted.end,
				}
			: undefined;
	if (moved && sameRange(moved, zone)) return [range];
	const kept = subtractRange(range, zone);
	if (!moved) return kept;
	// A kept piece that joins the moved one into a rectangle is one piece in Excel.
	return joinAdjacent(kept, moved);
}

/** Join one neighbouring rectangle when the result has no gaps. */
export function joinAdjacent(parts: readonly CellRange[], moved: CellRange): CellRange[] {
	const span = (r: CellRange, axis: Axis): [number, number] => [r.start[axis], r.end[axis]];
	const joins = (piece: CellRange): boolean =>
		(['row', 'col'] as const).some((axis) => {
			const cross = axis === 'row' ? 'col' : 'row';
			const [a0, a1] = span(piece, axis);
			const [b0, b1] = span(moved, axis);
			const [c0, c1] = span(piece, cross);
			const [d0, d1] = span(moved, cross);
			return a0 === b0 && a1 === b1 && (c1 + 1 === d0 || d1 + 1 === c0);
		});
	const beside = parts.findIndex(joins);
	if (beside < 0) return [...parts, moved];
	const piece = parts[beside]!;
	return [
		...parts.filter((_, i) => i !== beside),
		{
			start: {
				row: Math.min(piece.start.row, moved.start.row),
				col: Math.min(piece.start.col, moved.start.col),
			},
			end: {
				row: Math.max(piece.end.row, moved.end.row),
				col: Math.max(piece.end.col, moved.end.col),
			},
		},
	];
}

/** `a` minus `b`: up to four rectangles covering what of `a` lies outside `b`. */
export function subtractRange(a: CellRange, b: CellRange): CellRange[] {
	if (!rangesIntersect(a, b)) return [a];
	const out: CellRange[] = [];
	const top = Math.max(a.start.row, b.start.row);
	const bottom = Math.min(a.end.row, b.end.row);
	if (a.start.row < b.start.row)
		out.push({ start: a.start, end: { row: b.start.row - 1, col: a.end.col } });
	if (a.end.row > b.end.row)
		out.push({ start: { row: b.end.row + 1, col: a.start.col }, end: a.end });
	if (a.start.col < b.start.col)
		out.push({ start: { row: top, col: a.start.col }, end: { row: bottom, col: b.start.col - 1 } });
	if (a.end.col > b.end.col)
		out.push({ start: { row: top, col: b.end.col + 1 }, end: { row: bottom, col: a.end.col } });
	return out;
}

export const sameRange = (a: CellRange, b: CellRange): boolean =>
	a.start.row === b.start.row &&
	a.start.col === b.start.col &&
	a.end.row === b.end.row &&
	a.end.col === b.end.col;

export const rangeWithin = (inner: CellRange, outer: CellRange): boolean =>
	inner.start.row >= outer.start.row &&
	inner.end.row <= outer.end.row &&
	inner.start.col >= outer.start.col &&
	inner.end.col <= outer.end.col;

export const cellRange = (row: number, col: number, row2 = row, col2 = col): CellRange => ({
	start: { row, col },
	end: { row: row2, col: col2 },
});
