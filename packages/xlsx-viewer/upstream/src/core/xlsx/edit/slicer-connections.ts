import type { PivotTable, Workbook } from '../model';
import { cloneBook } from '../slicer/book';
import { connectablePivots, linkedSlicerTargets, slicerPivotTargets } from '../slicer/connections';
import { hiddenItemKeys } from '../pivot/item-filters';
import type { EditContext } from './context';
import { filterSlicerPivot, syncSlicerFields } from './slicers';
import { filterTimelinePivot } from './timelines';
import { timelineCacheKept } from '../slicer/kept';

/** A PivotTable by sheet index and name. */
export interface SlicerConnectionRef {
	sheet: number;
	name: string;
}

/** One line of the Report Connections dialog. */
export interface SlicerConnection extends SlicerConnectionRef {
	/** The sheet's name, which the dialog shows beside the PivotTable's. */
	sheetName: string;
	connected: boolean;
}

/** The inverse side of Report Connections. Widgets sharing a cache have one switch. */
export function pivotFilterConnections(workbook: Workbook, sheet: number, name: string) {
	const book = workbook.slicers;
	if (!book) return [];
	const labels = new Map<string, string[]>();
	for (const view of [...book.slicers, ...book.timelines]) {
		const list = labels.get(view.cache) ?? [];
		list.push(view.caption ?? view.name);
		labels.set(view.cache, list);
	}
	return [...book.caches, ...book.timelineCaches].flatMap((cache) => {
		if ('source' in cache && cache.source.kind !== 'pivot') return [];
		const reports = slicerConnections(workbook, cache.name);
		const current = reports.find((entry) => entry.sheet === sheet && entry.name === name);
		if (!current) return [];
		const others = reports.filter((entry) => entry !== current && entry.connected);
		return [
			{
				cache: cache.name,
				label: labels.get(cache.name)?.join(', ') || cache.name,
				connected: current.connected,
				others: others.map((entry) => ({ sheet: entry.sheet, name: entry.name })),
			},
		];
	});
}

function pivotCacheOf(workbook: Workbook, cacheName: string) {
	const timeline = workbook.slicers?.timelineCaches.find((entry) => entry.name === cacheName);
	if (timeline) {
		if (!timelineCacheKept(workbook, timeline)) throw new Error('The timeline has no data source.');
		return timeline;
	}
	const cache = workbook.slicers?.caches.find((entry) => entry.name === cacheName);
	if (!cache) throw new Error('The slicer is not available.');
	if (cache.source.kind !== 'pivot')
		throw new Error('Report Connections are available for PivotTable slicers.');
	return cache;
}

/**
 * Report Connections: the PivotTables built on the slicer's pivot cache and whether the slicer
 * filters each, in sheet order.
 */
export function slicerConnections(workbook: Workbook, cacheName: string): SlicerConnection[] {
	const cache = pivotCacheOf(workbook, cacheName);
	const connected = new Set(slicerPivotTargets(workbook, cache).map(({ pivot }) => pivot));
	return connectablePivots(workbook, cache).map(({ sheet, sheetIndex, pivot }) => ({
		sheet: sheetIndex,
		name: pivot.name,
		sheetName: sheet.name,
		connected: connected.has(pivot),
	}));
}

/**
 * Connects the slicer to exactly the given PivotTables (Report Connections). Excel 16 applies
 * the slicer's selection to a newly connected report and clears it from a disconnected one; both
 * are refreshed. The session makes the change one undoable step.
 */
export function setSlicerConnections(
	ctx: EditContext,
	cacheName: string,
	pivots: readonly SlicerConnectionRef[],
): void {
	const { workbook } = ctx;
	const cache = pivotCacheOf(workbook, cacheName);
	const allowed = connectablePivots(workbook, cache);
	const invalid =
		'source' in cache
			? 'Choose PivotTables built on the data of the slicer.'
			: 'Choose a PivotTable with a date field.';
	const chosen = pivots.map((ref) => {
		const found = allowed.find(
			({ sheetIndex, pivot }) => sheetIndex === ref.sheet && pivot.name === ref.name,
		);
		if (!found) throw new Error(invalid);
		return found;
	});
	if (!chosen.length)
		throw new Error(
			'source' in cache
				? 'Connect the slicer to at least one PivotTable.'
				: 'Connect the timeline to at least one PivotTable.',
		);
	if (new Set(chosen.map(({ pivot }) => pivot)).size !== chosen.length) throw new Error(invalid);
	const current = slicerPivotTargets(workbook, cache);
	const field = cache.sourceName;
	const isCurrent = (pivot: PivotTable) => current.some((entry) => entry.pivot === pivot);
	const added = chosen.filter(({ pivot }) => !isCurrent(pivot));
	if (
		'source' in cache &&
		added.some(({ pivot }) => pivot.condition || pivot.moreConditions?.length)
	)
		throw new Error('Clear the PivotTable condition before connecting a slicer.');
	const removed = current.filter(({ pivot }) => !chosen.some((entry) => entry.pivot === pivot));
	if (!added.length && !removed.length) return;
	const refs = chosen.map(({ sheet, pivot }) => ({ tabId: sheet.sheetId, name: pivot.name }));
	ctx.run(
		'Report Connections',
		'view',
		[{ kind: 'meta' }],
		() => {
			const book = cloneBook(workbook);
			if ('source' in cache) {
				const entry = book.caches.find((item) => item.name === cacheName)!;
				if (entry.source.kind === 'pivot') entry.source.pivots = refs;
			} else {
				book.timelineCaches.find((item) => item.name === cacheName)!.pivots = refs;
			}
			book.dirty = true;
			workbook.slicers = book;
		},
		{ structural: false },
	);
	if (!('source' in cache)) {
		for (const { sheet, pivot } of added)
			filterTimelinePivot(
				ctx,
				{ tabId: sheet.sheetId, name: pivot.name },
				field,
				cache.selection ?? null,
			);
		for (const { sheet, pivot } of removed)
			filterTimelinePivot(ctx, { tabId: sheet.sheetId, name: pivot.name }, field, null);
		return;
	}
	const hidden = current[0] ? hiddenItemKeys(current[0].pivot, field) : new Set<string>();
	for (const { sheetIndex, pivot } of added)
		if (hidden.size || hiddenItemKeys(pivot, field).size)
			filterSlicerPivot(
				ctx,
				sheetIndex,
				livePivot(workbook, sheetIndex, pivot),
				field,
				hidden,
				false,
			);
	if (added.length) {
		const first = chosen[0]!;
		syncSlicerFields(ctx, livePivot(workbook, first.sheetIndex, first.pivot));
	}
	for (const { sheetIndex, pivot } of removed)
		if (hiddenItemKeys(pivot, field).size && !linkedSlicerTargets(workbook, pivot, field).length)
			filterSlicerPivot(
				ctx,
				sheetIndex,
				livePivot(workbook, sheetIndex, pivot),
				field,
				new Set(),
				true,
			);
}

/** The PivotTable object the sheet holds now (refreshing a sibling may have replaced it). */
function livePivot(workbook: Workbook, sheet: number, pivot: PivotTable): PivotTable {
	return workbook.sheets[sheet]?.pivotTables?.find((entry) => entry.name === pivot.name) ?? pivot;
}
