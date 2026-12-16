import type { PivotTable, PivotTablePatch, Workbook } from '../model';
import { slicerCacheKept, timelineCacheKept } from '../slicer/kept';
import { cloneBook, slicerOnPivot, timelineOnPivot } from '../slicer/book';
import { serialToIso } from '../pivot/dates';
import { boundsOfSerialRange } from '../slicer/timeline-periods';

/** The source date span, before applying any report or timeline filters. */
export function timelineBounds(pivot: PivotTable, field: string, date1904: boolean) {
	const column = pivot.fields.indexOf(field);
	let earliest = Infinity;
	let latest = -Infinity;
	for (const record of pivot.records) {
		const value = record[column];
		if (typeof value !== 'number') continue;
		earliest = Math.min(earliest, value);
		latest = Math.max(latest, value);
	}
	if (earliest > latest) throw new Error('Choose a PivotTable with a date field.');
	return boundsOfSerialRange(serialToIso(earliest, date1904), serialToIso(latest, date1904));
}

/** Called inside the report's undo scope. A rename must reach every cache that names
 * this report. A source refresh can change the years available on its timelines. */
export function updateReportLinks(
	workbook: Workbook,
	tabId: number,
	oldName: string,
	next: PivotTable,
	refresh: boolean,
): void {
	const book = cloneBook(workbook);
	for (const cache of [...book.caches, ...book.timelineCaches]) {
		const source = 'source' in cache ? cache.source : cache;
		if (!('pivots' in source)) continue;
		const ref = source.pivots.find((p) => p.tabId === tabId && p.name === oldName);
		if (!ref) continue;
		ref.name = next.name;
		if (refresh && 'bounds' in cache) {
			const bounds = timelineBounds(next, cache.sourceName, workbook.date1904);
			if (bounds.start === cache.bounds.start && bounds.end === cache.bounds.end) continue;
			cache.bounds = bounds;
			for (const view of book.timelines)
				if (
					view.cache === cache.name &&
					view.scrollPosition &&
					(view.scrollPosition < bounds.start || view.scrollPosition >= bounds.end)
				)
					view.scrollPosition = bounds.start;
		}
	}
	book.dirty = true;
	workbook.slicers = book;
}

/** Preserved caches still own their x14 ids even when no report is editable. */
function slicerIdAllocator(workbook: Workbook) {
	const used = new Set(workbook.source?.preservedSlicerCacheIds);
	for (const sheet of workbook.sheets)
		for (const pivot of sheet.pivotTables ?? [])
			if (pivot.slicerCacheId !== undefined) used.add(pivot.slicerCacheId);
	let next = 1_000_001;
	return () => {
		while (used.has(next)) next++;
		return next++;
	};
}

/** New in-memory cache identities for a sheet copy. The writer assigns the final OPC ids. */
export function rekeyCopiedPivots(workbook: Workbook, copies: readonly PivotTable[]): void {
	if (!copies.length) return;
	let nextCache = 0;
	const nextSlicer = slicerIdAllocator(workbook);
	for (const sheet of workbook.sheets)
		for (const pivot of sheet.pivotTables ?? []) {
			nextCache = Math.max(nextCache, (pivot.cacheId ?? -1) + 1);
		}
	type CacheGroup = { cacheId: number; slicerCacheId?: number };
	const groups = new Map<string, CacheGroup>();
	for (const pivot of copies) {
		const key = pivot.cacheId === undefined ? undefined : `${pivot.cacheId}\u0000${pivot.source}`;
		const group: CacheGroup = (key === undefined ? undefined : groups.get(key)) ?? {
			cacheId: nextCache++,
		};
		if (key !== undefined) groups.set(key, group);
		pivot.cacheId = group.cacheId;
		if (pivot.slicerCacheId !== undefined) {
			group.slicerCacheId ??= nextSlicer();
			pivot.slicerCacheId = group.slicerCacheId;
		}
	}
}

/**
 * The other PivotTables built on the same pivot cache as one (same cache identity and source):
 * refreshing a cache in Excel updates every report on it.
 */
export function pivotCacheSiblings(
	workbook: Workbook,
	s: number,
	name: string,
): [sheet: number, name: string][] {
	const pivot = workbook.sheets[s]?.pivotTables?.find((entry) => entry.name === name);
	if (pivot?.cacheId === undefined) return [];
	const siblings: [number, string][] = [];
	workbook.sheets.forEach((sheet, index) => {
		for (const other of sheet.pivotTables ?? [])
			if (other !== pivot && other.cacheId === pivot.cacheId && other.source === pivot.source)
				siblings.push([index, other.name]);
	});
	return siblings;
}

/** The sheets whose reports share `pivot`'s cache, `s` first (what a cache-wide change edits). */
export const pivotCacheSheets = (workbook: Workbook, s: number, name: string): number[] => [
	...new Set([s, ...pivotCacheSiblings(workbook, s, name).map(([sheet]) => sheet)]),
];

/**
 * The `x14:pivotCacheDefinition/@pivotCacheId` a new slicer or timeline on `pivot` uses. Excel
 * keeps it on the pivot cache, so every report sharing the cache gets the same one.
 */
export function ensureSlicerCacheId(workbook: Workbook, s: number, pivot: PivotTable): number {
	if (pivot.slicerCacheId !== undefined) return pivot.slicerCacheId;
	const id = slicerIdAllocator(workbook)();
	for (const [sheet, name] of pivotCacheSiblings(workbook, s, pivot.name)) {
		const sibling = workbook.sheets[sheet]?.pivotTables?.find((entry) => entry.name === name);
		if (!sibling) continue;
		sibling.slicerCacheId = id;
		sibling.dirty = true;
	}
	pivot.slicerCacheId = id;
	pivot.dirty = true;
	return id;
}

/** A cache owns the group definitions and formulas. The axes, visible measures, filters
 * and destinations belong to individual reports and must not be copied across. */
export function sharedPivotChanges(patch: PivotTablePatch, sibling: PivotTable): PivotTablePatch {
	const shared: PivotTablePatch = {};
	if (patch.dateGroups !== undefined) shared.dateGroups = patch.dateGroups;
	if (patch.fieldGroups !== undefined) shared.fieldGroups = patch.fieldGroups;
	if (patch.calculatedItems !== undefined) shared.calculatedItems = patch.calculatedItems;
	if (patch.formulaFields !== undefined || patch.calculatedField !== undefined) {
		const factor = patch.calculatedField;
		shared.calculatedField = null;
		shared.formulaFields = factor
			? [{ name: factor.name, formula: `${factor.field}*${factor.factor}` }]
			: (patch.formulaFields ?? []);
		// The legacy multiplier is also a visible measure. Keep that position when the
		// field still exists, without adding a new measure to every other report.
		const old = sibling.calculatedField;
		if (old && shared.formulaFields.some((field) => field.name === old.name))
			shared.additionalValues = [
				...(sibling.additionalValues ?? []),
				{ field: old.name, aggregate: 'sum', caption: old.caption },
			];
	}
	return shared;
}

/** Catch lost connections while the edit batch can still roll back the entire change. */
export function assertPivotConnections(workbook: Workbook, index: number, name: string): void {
	const tabId = workbook.sheets[index]?.sheetId;
	const book = workbook.slicers;
	if (tabId === undefined || !book) return;
	for (const cache of book.caches)
		if (slicerOnPivot(workbook, cache.name, tabId, name) && !slicerCacheKept(workbook, cache))
			throw new Error('Connected PivotTables must share the same data cache.');
	for (const cache of book.timelineCaches)
		if (timelineOnPivot(workbook, cache.name, tabId, name) && !timelineCacheKept(workbook, cache))
			throw new Error('The timeline has no data source.');
}
