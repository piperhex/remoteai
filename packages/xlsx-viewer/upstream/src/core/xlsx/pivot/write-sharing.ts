import type { PivotTable, Workbook } from '../model';
import { pivotHasSlicers } from '../slicer/book';

const groupKey = (pivot: PivotTable) =>
	pivot.cacheId === undefined ? undefined : `${pivot.cacheId}\u0000${pivot.source}`;

/**
 * Reports that shared a pivot cache when loaded are rewritten together: one rewritten report and
 * one carried verbatim would otherwise split the cache, and both halves would claim the slicer
 * identity (`x14:pivotCacheDefinition/@pivotCacheId`) of the one the slicers connect to.
 */
export function addCacheSiblings(workbook: Workbook, rewrite: Set<PivotTable>): void {
	const groups = new Map<string, PivotTable[]>();
	for (const sheet of workbook.sheets)
		for (const pivot of sheet.pivotTables ?? []) {
			const key = groupKey(pivot);
			if (key === undefined) continue;
			groups.set(key, [...(groups.get(key) ?? []), pivot]);
		}
	for (const members of groups.values())
		if (members.length > 1 && members.some((pivot) => pivot.dirty || rewrite.has(pivot)))
			for (const pivot of members) rewrite.add(pivot);
}

/**
 * The reports that must not claim the slicer identity of their cache: when edits split a shared
 * cache in two, the half no slicer or timeline is connected to writes its cache without it, so
 * the identity stays unique. `cacheOf` gives the written cache each report lands in.
 */
export function slicerIdentityDropped(
	workbook: Workbook,
	pivots: readonly PivotTable[],
	cacheOf: (pivot: PivotTable) => string,
): Set<PivotTable> {
	const byId = new Map<number, PivotTable[]>();
	for (const pivot of pivots)
		if (pivot.slicerCacheId !== undefined)
			byId.set(pivot.slicerCacheId, [...(byId.get(pivot.slicerCacheId) ?? []), pivot]);
	const dropped = new Set<PivotTable>();
	for (const members of byId.values()) {
		const caches = new Set(members.map(cacheOf));
		if (caches.size < 2) continue;
		const connected = (pivot: PivotTable) => {
			const sheet = workbook.sheets.find((entry) => entry.pivotTables?.includes(pivot));
			return !!sheet && pivotHasSlicers(workbook, sheet.sheetId, pivot.name);
		};
		const kept = new Set(members.filter(connected).map(cacheOf));
		if (kept.size > 1) throw new Error('Connected PivotTables must share the same data cache.');
		// Unconnected everywhere: the first cache keeps it for slicers kept verbatim.
		if (!kept.size) kept.add(cacheOf(members[0]!));
		for (const pivot of members) if (!kept.has(cacheOf(pivot))) dropped.add(pivot);
	}
	return dropped;
}
