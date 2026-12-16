import type {
	CellValue,
	PivotCaptionConditionKind,
	PivotCondition,
	PivotTable,
	PivotTopConditionKind,
	PivotValueConditionKind,
} from '../model';
import { pivotRowFields, pivotValueKey } from './data';
import { pivotColumnFields } from './axes';
import { pivotDateFilters } from './date-filters';
import {
	dateConditionMatches,
	isDateCondition,
	pivotDateFilterFields,
	validateDateCondition,
} from './date-condition';
import { pivotItemLabeler } from './item-labels';
import { pivotMeasureNumber, pivotMeasures } from './measures';
import { compileWildcard } from '../formula/functions/wildcard';
import { compareText } from '../formula/text-compare';

export const PIVOT_CAPTION_CONDITIONS: readonly PivotCaptionConditionKind[] = [
	'captionEqual',
	'captionNotEqual',
	'captionBeginsWith',
	'captionNotBeginsWith',
	'captionEndsWith',
	'captionNotEndsWith',
	'captionContains',
	'captionNotContains',
	'captionGreaterThan',
	'captionGreaterThanOrEqual',
	'captionLessThan',
	'captionLessThanOrEqual',
	'captionBetween',
	'captionNotBetween',
];
export const PIVOT_VALUE_CONDITIONS: readonly PivotValueConditionKind[] = [
	'valueEqual',
	'valueNotEqual',
	'valueGreaterThan',
	'valueGreaterThanOrEqual',
	'valueLessThan',
	'valueLessThanOrEqual',
	'valueBetween',
	'valueNotBetween',
];
export const PIVOT_TOP_CONDITIONS: readonly PivotTopConditionKind[] = ['count', 'percent', 'sum'];

type CaptionCondition = Extract<PivotCondition, { kind: PivotCaptionConditionKind }>;
type ValueCondition = Extract<PivotCondition, { kind: PivotValueConditionKind }>;
type TopCondition = Extract<PivotCondition, { kind: PivotTopConditionKind }>;

export const isCaptionCondition = (c: PivotCondition): c is CaptionCondition =>
	(PIVOT_CAPTION_CONDITIONS as readonly string[]).includes(c.kind);
export const isValueCondition = (c: PivotCondition): c is ValueCondition =>
	(PIVOT_VALUE_CONDITIONS as readonly string[]).includes(c.kind);
export const isTopCondition = (c: PivotCondition): c is TopCondition =>
	(PIVOT_TOP_CONDITIONS as readonly string[]).includes(c.kind);
export const isBetweenCondition = (c: PivotCondition): boolean => /Between$/.test(c.kind);

/** Every filter of a PivotTable, the outer field's first. */
export const pivotConditions = (
	pivot: Pick<PivotTable, 'condition' | 'moreConditions'>,
): PivotCondition[] => [
	...(pivot.condition ? [pivot.condition] : []),
	...(pivot.moreConditions ?? []),
];

/** The field a filter applies to: a row field, or for a date filter any date field it can name. */
export const conditionField = (pivot: Pick<PivotTable, 'rowField'>, c: PivotCondition): string =>
	c.field ?? pivot.rowField;

/** Timelines and ordinary date filters can coexist on different fields of a report. */
export function supportsTimelineField(pivot: PivotTable, field: string): boolean {
	return (
		!!pivot.dateFields?.includes(field) &&
		pivot.pageFilter?.field !== field &&
		pivotConditions(pivot).every((c) => isDateCondition(c) && conditionField(pivot, c) !== field)
	);
}

/** The filter on one row field, if any. */
export const pivotFieldCondition = (
	pivot: Pick<PivotTable, 'condition' | 'moreConditions' | 'rowField'>,
	field: string,
): PivotCondition | undefined =>
	pivotConditions(pivot).find((c) => conditionField(pivot, c) === field);

/**
 * The patch that sets (or with `null` clears) the filter of one row field and keeps the others:
 * the outer field's filter is `condition`, every other one an entry of `moreConditions`.
 */
export function pivotConditionPatch(
	pivot: Pick<PivotTable, 'condition' | 'moreConditions' | 'rowField'>,
	field: string,
	condition: PivotCondition | null,
): { condition: PivotCondition | null; moreConditions: PivotCondition[] } {
	const others = pivotConditions(pivot).filter((c) => conditionField(pivot, c) !== field);
	const next = condition
		? [...others, field === pivot.rowField ? { ...condition } : { ...condition, field }]
		: others;
	const outer = next.find((c) => conditionField(pivot, c) === pivot.rowField);
	const first = outer ? { ...outer } : null;
	if (first) delete first.field;
	return {
		condition: first,
		moreConditions: next.filter((c) => c !== outer).map((c) => ({ ...c, field: c.field! })),
	};
}

export function supportsPivotCondition(pivot: PivotTable): boolean {
	// A row label is evaluated after grouping and report/item filters. A connected
	// slicer additionally needs its own visible item set rebuilt from the report.
	return !pivot.dateFilter && pivot.slicerCacheId === undefined && !pivot.calculatedField;
}

const MAX_TOP = 2147483647;

function validateCondition(pivot: PivotTable, c: PivotCondition, rows: string[]): void {
	if (isDateCondition(c)) {
		const field = conditionField(pivot, c);
		if (!pivotDateFilterFields(pivot, [...rows, ...pivotColumnFields(pivot)]).includes(field))
			throw new Error('Choose a date field on the rows or columns of the PivotTable to filter.');
		if (pivotDateFilters(pivot).some((range) => range.field === field))
			throw new Error('A field filtered by a timeline cannot also take a date filter.');
		validateDateCondition(c);
		return;
	}
	if (!rows.includes(conditionField(pivot, c)))
		throw new Error('Choose a row field of the PivotTable to filter.');
	if (isCaptionCondition(c)) {
		const between = isBetweenCondition(c);
		if (
			typeof c.value !== 'string' ||
			c.value.length > 255 ||
			(between ? typeof c.value2 !== 'string' || c.value2.length > 255 : c.value2 !== undefined)
		)
			throw new Error('Enter a caption of at most 255 characters.');
		return;
	}
	if (
		!pivotMeasures(pivot)[c.measure] ||
		!Number.isInteger(c.measure) ||
		!Number.isFinite(c.value) ||
		!(isValueCondition(c) || isTopCondition(c))
	)
		throw new Error('Choose a measure and enter a finite filter value.');
	if (isValueCondition(c) && (isBetweenCondition(c) ? !Number.isFinite(c.value2) : 'value2' in c))
		throw new Error('Choose a measure and enter a finite filter value.');
	if (
		isTopCondition(c) &&
		(c.kind === 'count'
			? !Number.isInteger(c.value) || c.value < 1 || c.value > MAX_TOP
			: c.kind === 'percent'
				? c.value <= 0 || c.value > 100
				: c.value <= 0)
	)
		throw new Error(
			'Enter a positive Top 10 value (a whole number of items, or a percent up to 100).',
		);
}

/** Whether a caption passes a label filter; text tests use wildcards, comparisons collation. */
export function captionMatches(c: CaptionCondition, caption: string): boolean {
	const cmp = (bound: string) => compareText(caption, bound);
	switch (c.kind) {
		case 'captionGreaterThan':
			return cmp(c.value) > 0;
		case 'captionGreaterThanOrEqual':
			return cmp(c.value) >= 0;
		case 'captionLessThan':
			return cmp(c.value) < 0;
		case 'captionLessThanOrEqual':
			return cmp(c.value) <= 0;
		case 'captionBetween':
			return cmp(c.value) >= 0 && cmp(c.value2 ?? '') <= 0;
		case 'captionNotBetween':
			return cmp(c.value) < 0 || cmp(c.value2 ?? '') > 0;
		default: {
			const pattern = captionPattern(c);
			const hit = compileWildcard(pattern).test(caption);
			return c.kind.includes('Not') ? !hit : hit;
		}
	}
}

/** The wildcard pattern Excel stores in `customFilter/@val` for a text test. */
export function captionPattern(c: CaptionCondition): string {
	if (/BeginsWith$/.test(c.kind)) return `${c.value}*`;
	if (/EndsWith$/.test(c.kind)) return `*${c.value}`;
	if (/Contains$/.test(c.kind)) return `*${c.value}*`;
	return c.value;
}

function valueMatches(c: ValueCondition, total: number): boolean {
	const high = c.value2 ?? c.value;
	switch (c.kind) {
		case 'valueEqual':
			return total === c.value;
		case 'valueNotEqual':
			return total !== c.value;
		case 'valueGreaterThan':
			return total > c.value;
		case 'valueGreaterThanOrEqual':
			return total >= c.value;
		case 'valueLessThan':
			return total < c.value;
		case 'valueLessThanOrEqual':
			return total <= c.value;
		case 'valueBetween':
			return total >= c.value && total <= high;
		case 'valueNotBetween':
			return total < c.value || total > high;
	}
}

/**
 * The items a Top 10 filter keeps among one parent's items: largest (or smallest) totals first
 * until the count, the percent of the parent's total or the sum is reached; items tied with the
 * last one kept are kept too (measured in Excel, `excel-pivot-filter-top-*.xlsx`).
 */
function topItems(c: TopCondition, totals: Map<string, number>): Set<string> {
	const sorted = [...totals].sort((a, b) => (c.bottom ? a[1] - b[1] : b[1] - a[1]));
	const whole = sorted.reduce((sum, [, total]) => sum + total, 0);
	const threshold = c.kind === 'percent' ? (whole * c.value) / 100 : c.value;
	const kept = new Set<string>();
	let last: number | undefined;
	let running = 0;
	for (const [key, total] of sorted) {
		const reached = c.kind === 'count' ? kept.size >= c.value : running >= threshold;
		if (kept.size && reached && total !== last) break;
		kept.add(key);
		running += total;
		last = total;
	}
	return kept;
}

function applyOne(pivot: PivotTable, records: CellValue[][], c: PivotCondition): CellValue[][] {
	const rows = pivotRowFields(pivot);
	const name = conditionField(pivot, c);
	const level = rows.indexOf(name);
	const field = pivot.fields.indexOf(name);
	if (isDateCondition(c)) {
		const date1904 = pivot.date1904 ?? false;
		return records.filter((record) => {
			const value = record[field];
			return typeof value === 'number' && dateConditionMatches(c, value, date1904);
		});
	}
	if (isCaptionCondition(c)) {
		const label = pivotItemLabeler(pivot);
		const cache = new Map<string, boolean>();
		return records.filter((record) => {
			const value = record[field] ?? null;
			const key = pivotValueKey(value);
			let hit = cache.get(key);
			if (hit === undefined) cache.set(key, (hit = captionMatches(c, String(label(name, value)))));
			return hit;
		});
	}
	const parents = rows.slice(0, level).map((parent) => pivot.fields.indexOf(parent));
	const parentKey = (record: CellValue[]) =>
		JSON.stringify(parents.map((index) => pivotValueKey(record[index] ?? null)));
	const groups = new Map<string, Map<string, CellValue[][]>>();
	for (const record of records) {
		const outer = parentKey(record);
		let items = groups.get(outer);
		if (!items) groups.set(outer, (items = new Map()));
		const key = pivotValueKey(record[field] ?? null);
		const group = items.get(key);
		if (group) group.push(record);
		else items.set(key, [record]);
	}
	const measure = pivotMeasures(pivot)[c.measure]!;
	const kept = new Map<string, Set<string>>();
	for (const [outer, items] of groups) {
		const totals = new Map<string, number>();
		for (const [key, group] of items) {
			const total = pivotMeasureNumber(pivot, group, measure);
			if (typeof total === 'number') totals.set(key, total);
		}
		kept.set(
			outer,
			isTopCondition(c)
				? topItems(c, totals)
				: new Set(
						[...totals]
							.filter(([, total]) => valueMatches(c as ValueCondition, total))
							.map(([key]) => key),
					),
		);
	}
	return records.filter((record) =>
		kept.get(parentKey(record))?.has(pivotValueKey(record[field] ?? null)),
	);
}

/** Date conditions target original serials. Label and value filters target displayed
 * groups and calculated items, which need not have a source date of their own. */
export function applyPivotCondition(
	pivot: PivotTable,
	project: (source: PivotTable) => PivotTable = (source) => source,
): PivotTable {
	const conditions = pivotConditions(pivot);
	if (!conditions.length) return project(pivot);
	// Date filters only drop records, so they work with every layout and filter.
	if (conditions.some((c) => !isDateCondition(c)) && !supportsPivotCondition(pivot))
		throw new Error('This PivotTable layout does not support caption or value filters.');
	const rows = pivotRowFields(pivot);
	const seen = new Set<string>();
	for (const c of conditions) {
		validateCondition(pivot, c, rows);
		const name = conditionField(pivot, c);
		if (seen.has(name)) throw new Error('Each row field takes one label or value filter.');
		seen.add(name);
	}
	let raw = pivot.records;
	for (const c of conditions) if (isDateCondition(c)) raw = applyOne(pivot, raw, c);
	const displayed = project(raw === pivot.records ? pivot : { ...pivot, records: raw });
	let records = displayed.records;
	for (const c of conditions) if (!isDateCondition(c)) records = applyOne(displayed, records, c);
	return records === displayed.records ? displayed : { ...displayed, records };
}
