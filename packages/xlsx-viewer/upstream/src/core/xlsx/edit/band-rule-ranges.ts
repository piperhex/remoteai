import { type CellRange, MAX_COL, MAX_ROW } from '../address';
import { type AxisShift, splitRangeInBand } from './range-math';
import type { Band } from './shift-sheet';

export interface RuleArea {
	source: CellRange;
	pieces: CellRange[];
	inherited?: CellRange;
}

/** Excel copies the rule from the left (above for a vertical insertion)
 * into a gap inside the rule's extent. A partial band copies only the
 * intersecting strip. Keep it with its donor when formulas split. */
export function ruleAreas(ranges: CellRange[], shift: AxisShift, band: Band): RuleArea[] {
	const { at, axis, count } = shift;
	const cross = axis === 'row' ? 'col' : 'row';
	const inside = count > 0 && ranges.some((r) => r.end[axis] >= at);
	const first: RuleArea[] = [];
	const last: RuleArea[] = [];
	for (const source of ranges) {
		const { start, end } = source;
		const pieces = splitRangeInBand(source, shift, band.lo, band.hi);
		if (!pieces.length) continue;
		const area: RuleArea = { source, pieces };
		const lo = Math.max(start[cross], band.lo);
		const hi = Math.min(end[cross], band.hi);
		if (lo <= hi && inside && end[axis] === at - 1) {
			area.inherited = {
				start: { ...start, [axis]: at, [cross]: lo },
				end: {
					...end,
					[axis]: Math.min(axis === 'row' ? MAX_ROW : MAX_COL, at + count - 1),
					[cross]: hi,
				},
			};
		}
		const split =
			start[axis] < at
				? end[axis] >= at
				: count < 0 && start[axis] < at - count && end[axis] >= at - count;
		(lo <= hi && split ? last : first).push(area);
	}
	return first.concat(last);
}

/** Join adjacent pieces only along the shift axis and only for an exact
 * rectangle. Joining partial edges would extend the rule into other cells. */
export function joinRuleAreas(
	areas: RuleArea[],
	shift: AxisShift,
	validation: boolean,
): CellRange[] {
	const { axis, at, count } = shift;
	const cross = axis === 'row' ? 'col' : 'row';
	const ranges: CellRange[] = [];
	const extra = areas.flatMap((area) => area.inherited ?? []);
	for (const { pieces } of areas) {
		if (!extra.length || pieces.length === 1) ranges.push(...pieces);
		else {
			// Validation writes the split in ascending source order. Conditional
			// formatting writes the same fragments in the opposite order.
			extra.push(...pieces.slice().sort((a, b) => a.start[cross] - b.start[cross]));
		}
	}
	if (extra.length) {
		if (!validation) extra.reverse();
		for (const range of extra) ranges.push(range);
	}
	if (!extra.length && (count > 0 || areas.length < 2)) return ranges;
	const ends = new Map<string, number>();
	const starts = new Map<string, number>();
	ranges.forEach(({ start, end }, i) => {
		const key = `${start[cross]}:${end[cross]}`;
		if (end[axis] === at - 1) ends.set(key, i);
		if (start[axis] === at) starts.set(key, i);
	});
	const joined = new Set<number>();
	const combined: CellRange[] = [];
	for (const [key, i] of ends) {
		const j = starts.get(key);
		if (j === undefined) continue;
		joined.add(i);
		joined.add(j);
		combined.push({ start: ranges[i]!.start, end: ranges[j]!.end });
	}
	return joined.size ? ranges.filter((_, i) => !joined.has(i)).concat(combined) : ranges;
}
