import type {
	PivotItemFilter,
	PivotTable,
	SlicerCache,
	TimelineCache,
	Workbook,
	Worksheet,
} from '../model';
import { pivotItems, pivotValueKey } from '../pivot/data';
import { hiddenItemKeys } from '../pivot/item-filters';
import { supportsTimelineField } from '../pivot/condition';

/** One PivotTable a slicer filters, resolved from its `tabId` and name. */
export interface SlicerPivotTarget {
	sheet: Worksheet;
	sheetIndex: number;
	pivot: PivotTable;
}

/** Finds the PivotTable a slicer or timeline cache names by sheet id (`tabId`) and name. */
export function pivotByRef(
	workbook: Workbook,
	ref: { tabId: number; name: string },
): SlicerPivotTarget | undefined {
	const sheetIndex = workbook.sheets.findIndex((sheet) => sheet.sheetId === ref.tabId);
	const sheet = workbook.sheets[sheetIndex];
	const pivot = sheet?.pivotTables?.find((entry) => entry.name === ref.name);
	return sheet && pivot ? { sheet, sheetIndex, pivot } : undefined;
}

/**
 * Every PivotTable a pivot slicer is connected to (Report Connections), in the cache's order.
 * Connections whose PivotTable is gone are left out.
 */
export function slicerPivotTargets(
	workbook: Workbook,
	cache: SlicerCache | TimelineCache,
): SlicerPivotTarget[] {
	if (!('source' in cache)) return cache.pivots.flatMap((ref) => pivotByRef(workbook, ref) ?? []);
	if (cache.source.kind !== 'pivot') return [];
	return cache.source.pivots.flatMap((ref) => pivotByRef(workbook, ref) ?? []);
}

/** Multiple slicer definitions can meet at a report. One field has just one hidden-item
 * list there, so changes reach the other reports through that shared selection. */
export function linkedSlicerTargets(workbook: Workbook, pivot: PivotTable, field: string) {
	const groups = new Map<PivotTable, SlicerPivotTarget[][]>();
	for (const cache of workbook.slicers?.caches ?? []) {
		if (cache.source.kind !== 'pivot' || cache.sourceName !== field) continue;
		const targets = slicerPivotTargets(workbook, cache);
		for (const target of targets) {
			const lists = groups.get(target.pivot);
			if (lists) lists.push(targets);
			else groups.set(target.pivot, [targets]);
		}
	}
	const seen = new Set<SlicerPivotTarget[]>();
	const found = new Map<PivotTable, SlicerPivotTarget>();
	const pending = new Set([pivot]);
	for (const current of pending)
		for (const targets of groups.get(current) ?? []) {
			if (seen.has(targets)) continue;
			seen.add(targets);
			for (const target of targets) {
				found.set(target.pivot, target);
				pending.add(target.pivot);
			}
		}
	return [...found.values()];
}

/**
 * The PivotTables a slicer can be connected to: every report built on the pivot cache the
 * slicer filters (the same `x14:pivotCacheDefinition/@pivotCacheId`, cache and source), as
 * Excel's Report Connections dialog lists them. A report that shows the field as its report
 * filter is left out: a slicer and a report filter cannot filter the same field.
 */
export function connectablePivots(
	workbook: Workbook,
	cache: SlicerCache | TimelineCache,
): SlicerPivotTarget[] {
	const source = 'source' in cache ? cache.source : cache;
	if (!('pivotCacheId' in source)) return [];
	const anchor = slicerPivotTargets(workbook, cache)[0]?.pivot;
	const otherTimelines = new Set<PivotTable>();
	if (!('source' in cache)) {
		for (const other of workbook.slicers?.timelineCaches ?? [])
			if (other.name !== cache.name && other.sourceName === cache.sourceName)
				for (const { pivot } of slicerPivotTargets(workbook, other)) otherTimelines.add(pivot);
	}
	const found: SlicerPivotTarget[] = [];
	workbook.sheets.forEach((sheet, sheetIndex) => {
		for (const pivot of sheet.pivotTables ?? [])
			if (
				pivot.slicerCacheId === source.pivotCacheId &&
				(pivot === anchor ||
					(anchor?.cacheId !== undefined &&
						pivot.cacheId === anchor.cacheId &&
						pivot.source === anchor.source)) &&
				('source' in cache ||
					(supportsTimelineField(pivot, cache.sourceName) && !otherTimelines.has(pivot))) &&
				pivot.fields.includes(cache.sourceName) &&
				pivot.pageFilter?.field !== cache.sourceName
			)
				found.push({ sheet, sheetIndex, pivot });
	});
	// By sheet, then by name, as the Report Connections list reads.
	return found.sort(
		(a, b) => a.sheetIndex - b.sheetIndex || a.pivot.name.localeCompare(b.pivot.name),
	);
}

/** Whether every connected PivotTable hides the same items of the slicer's field. */
export function slicerSelectionsAgree(
	pivots: readonly Pick<PivotTable, 'itemFilters'>[],
	field: string,
): boolean {
	const keys = pivots.map((pivot) => JSON.stringify([...hiddenItemKeys(pivot, field)].sort()));
	return keys.every((key) => key === keys[0]);
}

/**
 * The item filters of `pivot` with `field` hiding the items whose keys are in `hidden` (none:
 * the field's filter is cleared), as a slicer selection sets them.
 */
export function itemFiltersHiding(
	pivot: PivotTable,
	field: string,
	hidden: ReadonlySet<string>,
): PivotItemFilter[] | undefined {
	const values = pivotItems(pivot, field).filter((value) => hidden.has(pivotValueKey(value)));
	const others = (pivot.itemFilters ?? []).filter((entry) => entry.field !== field);
	const next = values.length ? [...others, { field, hidden: values }] : others;
	return next.length ? next : undefined;
}
