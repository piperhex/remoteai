import type { CellValue, PivotItemFilter, PivotTable } from '../model';
import { pivotItems, pivotValueKey } from './data';
import { pivotDateFilters } from './date-filters';
import { derivedDateFields, derivedDateLabels, expandDateGroups } from './date-groups';

type FilterFields = Pick<PivotTable, 'fields' | 'records'> & {
	itemFilters?: PivotTable['itemFilters'];
	dateFilter?: NonNullable<PivotTable['dateFilter']>;
	moreDateFilters?: NonNullable<PivotTable['moreDateFilters']>;
	dateFields?: PivotTable['dateFields'];
	dateGroups?: PivotTable['dateGroups'];
	date1904?: boolean | undefined;
};

/**
 * The items a filter on `field` can hide: the cached values of a source field, or the group items
 * of a date group field (`Months (Date)`), whose hidden items Excel keeps on the group field.
 */
function filterableItems(pivot: FilterFields, field: string): CellValue[] | undefined {
	if (pivot.fields.includes(field)) return pivotItems(pivot, field);
	return derivedDateLabels(pivot, field);
}

/** The cached-item keys hidden from `field`, empty when it has no item filter. */
export function hiddenItemKeys(pivot: Pick<PivotTable, 'itemFilters'>, field: string): Set<string> {
	const filter = pivot.itemFilters?.find((entry) => entry.field === field);
	return new Set((filter?.hidden ?? []).map(pivotValueKey));
}

/** Limits the number of choices an interactive field filter can present. */
export function pivotFilterItems(pivot: PivotTable, field: string): CellValue[] | undefined {
	const index = pivot.fields.indexOf(field);
	if (index < 0) return derivedFilterItems(pivot, field);
	if (pivot.fieldGroups?.some((group) => group.field === field)) return undefined;
	const keys = new Set<string>();
	for (const row of pivot.records) {
		const value = row[index] ?? null;
		if (typeof value === 'string' && value.length > 1_000) return undefined;
		keys.add(pivotValueKey(value));
		if (keys.size > 1_000) return undefined;
	}
	return pivotItems(pivot, field);
}

/** The group items of a date group field that hold dates, and the hidden ones, in item order. */
function derivedFilterItems(pivot: PivotTable, field: string): CellValue[] | undefined {
	const labels = derivedDateLabels(pivot, field);
	if (!labels || labels.length > 1_000) return undefined;
	const expanded = expandDateGroups(pivot);
	const index = expanded.fields.indexOf(field);
	const used = new Set(expanded.records.map((record) => record[index]));
	const hidden = hiddenItemKeys(pivot, field);
	return labels.filter((label) => used.has(label) || hidden.has(pivotValueKey(label)));
}

/** Fields that carry at least one hidden item. */
export function filteredFields(pivot: Pick<PivotTable, 'itemFilters'>): Set<string> {
	return new Set(
		(pivot.itemFilters ?? []).filter((entry) => entry.hidden.length).map((entry) => entry.field),
	);
}

/** The pivot restricted to the records whose filtered fields show a visible item. */
export function applyPivotItemFilters(pivot: PivotTable): PivotTable {
	const active = (pivot.itemFilters ?? []).filter((entry) => entry.hidden.length);
	const ranges = pivotDateFilters(pivot).map((range) => ({
		...range,
		index: pivot.fields.indexOf(range.field),
	}));
	if (!active.length && !ranges.length) return pivot;
	// Filters on date group fields apply once the groups are expanded (`applyGroupItemFilters`).
	const tests = active
		.map((entry) => ({
			index: pivot.fields.indexOf(entry.field),
			hidden: new Set(entry.hidden.map(pivotValueKey)),
		}))
		.filter((test) => test.index >= 0);
	return {
		...pivot,
		records: pivot.records.filter((record) => {
			for (const range of ranges) {
				const value = record[range.index];
				if (typeof value !== 'number' || value < range.start || value >= range.end + 1)
					return false;
			}
			return tests.every((test) => !test.hidden.has(pivotValueKey(record[test.index] ?? null)));
		}),
	};
}

/** The records whose date group items are not hidden; `pivot` has its groups expanded. */
export function applyGroupItemFilters(pivot: PivotTable): PivotTable {
	const names = new Set(derivedDateFields(pivot).map((entry) => entry.name));
	const derived = (pivot.itemFilters ?? []).filter(
		(entry) => entry.hidden.length && names.has(entry.field),
	);
	if (!derived.length) return pivot;
	const scoped: PivotTable = { ...pivot, itemFilters: derived };
	delete scoped.dateFilter;
	delete scoped.moreDateFilters;
	return { ...applyPivotItemFilters(scoped), itemFilters: pivot.itemFilters! };
}

/** Items of one field that still have at least one record under the other filters. */
export function itemsWithData(pivot: PivotTable, field: string): Set<string> {
	const others: PivotItemFilter[] = (pivot.itemFilters ?? []).filter((e) => e.field !== field);
	const scoped = applyPivotItemFilters({ ...pivot, itemFilters: others });
	const index = pivot.fields.indexOf(field);
	return new Set(scoped.records.map((record) => pivotValueKey(record[index] ?? null)));
}

function validateDateFilter(pivot: FilterFields): void {
	if (
		pivot.moreDateFilters !== undefined &&
		(!pivot.dateFilter || !Array.isArray(pivot.moreDateFilters))
	)
		throw new Error('Choose a valid timeline date range.');
	const seen = new Set<string>();
	for (const range of pivotDateFilters(pivot)) {
		if (
			!range ||
			typeof range !== 'object' ||
			seen.has(range.field) ||
			!(pivot.dateFields ?? []).includes(range.field) ||
			!Number.isFinite(range.start) ||
			!Number.isFinite(range.end) ||
			range.start > range.end
		)
			throw new Error('Choose a valid timeline date range.');
		seen.add(range.field);
	}
}

export function validatePivotItemFilters(pivot: FilterFields & { pageFilter?: { field: string } }) {
	validateDateFilter(pivot);
	const filters = pivot.itemFilters;
	if (filters === undefined) return;
	if (!Array.isArray(filters)) throw new Error('Choose valid PivotTable item filters.');
	const seen = new Set<string>();
	for (const filter of filters) {
		if (
			!filter ||
			typeof filter !== 'object' ||
			typeof filter.field !== 'string' ||
			!Array.isArray(filter.hidden) ||
			!filterableItems(pivot, filter.field) ||
			seen.has(filter.field) ||
			pivot.pageFilter?.field === filter.field
		)
			throw new Error('Choose valid PivotTable item filters.');
		seen.add(filter.field);
		const items = new Map(filterableItems(pivot, filter.field)!.map((v) => [pivotValueKey(v), v]));
		const keys = filter.hidden.map(pivotValueKey);
		if (new Set(keys).size !== keys.length || keys.some((key) => !items.has(key)))
			throw new Error('A hidden PivotTable item is not in the source.');
		if (keys.length && keys.length >= items.size)
			throw new Error('At least one PivotTable item must stay visible.');
	}
}

/** Drops hidden items the refreshed source no longer has (and filters left empty). */
export function pruneItemFilters(pivot: FilterFields): PivotItemFilter[] | undefined {
	if (!pivot.itemFilters) return undefined;
	const next: PivotItemFilter[] = [];
	for (const filter of pivot.itemFilters) {
		const items = filterableItems(pivot, filter.field);
		if (!items) continue;
		const present = new Map(items.map((v) => [pivotValueKey(v), v]));
		const hidden = filter.hidden.filter((value: CellValue) => present.has(pivotValueKey(value)));
		if (hidden.length && hidden.length < present.size) next.push({ field: filter.field, hidden });
	}
	return next.length ? next : undefined;
}
