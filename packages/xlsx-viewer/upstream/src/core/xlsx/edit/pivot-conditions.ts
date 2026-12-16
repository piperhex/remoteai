import type { PivotCondition, PivotTable, PivotTablePatch, PivotValueField } from '../model';
import { pivotColumnFields, pivotRowFields } from '../pivot/axes';
import { conditionField, pivotConditions } from '../pivot/condition';
import { isDateCondition, pivotDateFilterFields } from '../pivot/date-condition';
import { pivotMeasures } from '../pivot/measures';

/** A saved value filter names a measure by position. Never retarget it to a
 * different source column just because the user rearranged the Values area. */
function measureIndex(old: PivotValueField, measures: PivotValueField[]): number {
	const matches = measures.filter((entry) => entry.field === old.field);
	const exact = matches.find((entry) => entry.caption === old.caption);
	if (exact) return measures.indexOf(exact);
	if (matches.length === 1) return measures.indexOf(matches[0]!);
	const same = matches.filter((entry) => entry.aggregate === old.aggregate);
	if (same.length > 1) throw new Error('Choose a measure and enter a finite filter value.');
	return same.length ? measures.indexOf(same[0]!) : -1;
}

/** Anchor filters to field names before changing axes. The outer condition is
 * stored without a field, including when a different row becomes outermost. */
export function reconcilePivotConditions(
	next: PivotTable,
	old: PivotTable,
	patch: PivotTablePatch,
	connected: boolean,
): void {
	const rows = pivotRowFields(next);
	const dates = pivotDateFilterFields(next, [...rows, ...pivotColumnFields(next)]);
	const previous = pivotMeasures(old);
	const measures = pivotMeasures(next);
	const retained: PivotCondition[] = [];
	delete next.condition;
	delete next.moreConditions;
	// The patch replaces the slot a condition was stored in (the outer condition or the
	// others), wherever its field sits after the edit.
	const kept = [
		...(old.condition && patch.condition === undefined ? [old.condition] : []),
		...(patch.moreConditions === undefined ? (old.moreConditions ?? []) : []),
	];
	for (const condition of kept) {
		const field = conditionField(old, condition);
		if (!(isDateCondition(condition) ? dates : rows).includes(field)) continue;
		const outer = field === next.rowField;
		if (outer && patch.condition !== undefined) continue;
		const copy: PivotCondition = { ...condition, field };
		if ('measure' in copy) {
			const target = previous[copy.measure];
			if (!target) throw new Error('Choose a measure and enter a finite filter value.');
			copy.measure = measureIndex(target, measures);
			if (copy.measure < 0) continue;
		}
		if (outer) {
			next.condition = copy;
			delete next.condition.field;
		} else retained.push(copy);
	}
	if (patch.condition) next.condition = { ...patch.condition };
	const further = patch.moreConditions ?? retained;
	if (further.length) next.moreConditions = structuredClone(further);
	if (connected && pivotConditions(next).some((entry) => !isDateCondition(entry)))
		throw new Error('Remove connected slicers and timelines before setting a condition.');
}
