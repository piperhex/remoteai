import { createGridMetrics } from '../layout/metrics';
import { anchorToPixelBox, pixelBoxToAnchor } from '../layout/anchors';
import type { PivotTable, Timeline, TimelineCache } from '../model';
import { isoToSerial, serialToIso } from '../pivot/dates';
import { cloneBook, removeTimelines, timelineOnPivot } from '../slicer/book';
import { pivotDateFilters, setPivotDateFilters } from '../pivot/date-filters';
import { supportsTimelineField } from '../pivot/condition';
import { pivotByRef } from '../slicer/connections';
import { timelineCacheKept } from '../slicer/kept';
import { slicerFrameXml } from '../slicer/frame';
import { toIsoDate, type TimelineSelection } from '../slicer/timeline-periods';
import { type EditContext, sheetAt } from './context';
import { ensureSlicerCacheId, pivotCacheSheets, timelineBounds } from './pivot-cache-group';
import { writePivot } from './pivots';

const TIMELINE_BOX = { w: 480, h: 130 };

function cacheOf(ctx: EditContext, name: string): TimelineCache {
	const cache = ctx.workbook.slicers?.timelineCaches.find((entry) => entry.name === name);
	if (!cache) throw new Error('The timeline is not available.');
	return cache;
}

/**
 * Filter all connected reports and store the selection in the same session batch.
 */
export function setTimelineSelection(
	ctx: EditContext,
	cacheName: string,
	selection: TimelineSelection | null,
): void {
	const cache = cacheOf(ctx, cacheName);
	if (!timelineCacheKept(ctx.workbook, cache)) throw new Error('The timeline has no data source.');
	for (const ref of cache.pivots) filterTimelinePivot(ctx, ref, cache.sourceName, selection);
	ctx.run(
		selection ? 'Filter timeline' : 'Clear timeline filter',
		'view',
		[{ kind: 'meta' }],
		() => {
			const book = cloneBook(ctx.workbook);
			const entry = book.timelineCaches.find((item) => item.name === cacheName)!;
			if (selection) {
				entry.selection = { ...selection };
				entry.filterType = 'dateBetween';
			} else {
				delete entry.selection;
				entry.filterType = 'unknown';
			}
			book.dirty = true;
			ctx.workbook.slicers = book;
		},
		{ structural: false },
	);
}

/** Resolve each report immediately before writing, keeping ranges on the other fields intact. */
export function filterTimelinePivot(
	ctx: EditContext,
	ref: TimelineCache['pivots'][number],
	field: string,
	selection: TimelineSelection | null,
): void {
	const target = pivotByRef(ctx.workbook, ref);
	if (!target?.pivot.dateFields?.includes(field))
		throw new Error('The timeline has no data source.');
	const { pivot, sheetIndex } = target;
	const ranges = pivotDateFilters(pivot);
	const index = ranges.findIndex((range) => range.field === field);
	if (selection) {
		if (!supportsTimelineField(pivot, field))
			throw new Error('Clear the PivotTable condition before inserting a timeline.');
		const start = isoToSerial(selection.start, ctx.workbook.date1904);
		const end = isoToSerial(selection.end, ctx.workbook.date1904);
		if (start === undefined || end === undefined || start > end)
			throw new Error('Choose a valid timeline date range.');
		ranges[index < 0 ? ranges.length : index] = {
			field,
			start: Math.floor(start),
			end: Math.floor(end),
		};
	} else {
		if (index < 0) return;
		ranges.splice(index, 1);
	}
	const next: PivotTable = { ...pivot };
	setPivotDateFilters(next, ranges);
	writePivot(
		ctx,
		sheetIndex,
		next,
		pivot,
		selection ? 'Filter timeline' : 'Clear timeline filter',
		undefined,
		true,
	);
}

export interface TimelinePatch {
	caption?: string;
	level?: number;
	showHeader?: boolean;
	showSelectionLabel?: boolean;
	showTimeLevel?: boolean;
	showHorizontalScrollbar?: boolean;
	style?: string;
}

/** Changes a timeline's caption, time level or visible parts (one undo step). */
export function updateTimeline(ctx: EditContext, name: string, patch: TimelinePatch): void {
	if (!ctx.workbook.slicers?.timelines.some((entry) => entry.name === name))
		throw new Error('The timeline is not available.');
	if (
		(patch.level !== undefined && ![0, 1, 2, 3].includes(patch.level)) ||
		(patch.caption !== undefined && patch.caption.length > 255)
	)
		throw new Error('Choose a valid timeline setting.');
	ctx.run(
		'Format timeline',
		'view',
		[{ kind: 'meta' }],
		() => {
			const book = cloneBook(ctx.workbook);
			const entry = book.timelines.find((item) => item.name === name)!;
			for (const key of [
				'caption',
				'showHeader',
				'showSelectionLabel',
				'showTimeLevel',
				'showHorizontalScrollbar',
				'style',
			] as const)
				if (patch[key] !== undefined)
					(entry as unknown as Record<string, unknown>)[key] = patch[key];
			if (patch.level !== undefined) {
				entry.level = patch.level;
				entry.selectionLevel = patch.level;
				delete entry.scrollPosition;
			}
			book.dirty = true;
			ctx.workbook.slicers = book;
		},
		{ structural: false },
	);
}

/** Inserts a timeline for a date field of a PivotTable on sheet `s` (one undo step). */
export function insertTimeline(
	ctx: EditContext,
	s: number,
	ref: { pivot: string; field: string },
): string {
	const { workbook } = ctx;
	const sheet = sheetAt(workbook, s);
	const pivot = sheet.pivotTables?.find((entry) => entry.name === ref.pivot);
	if (!pivot || !pivot.dateFields?.includes(ref.field))
		throw new Error('Choose a PivotTable with a date field.');
	if (!supportsTimelineField(pivot, ref.field))
		throw new Error('Clear the PivotTable condition before inserting a timeline.');
	const bounds = timelineBounds(pivot, ref.field, workbook.date1904);
	const taken = new Set([
		...(workbook.slicers?.slicers ?? []).map((entry) => entry.name.toLowerCase()),
		...(workbook.slicers?.timelines ?? []).map((entry) => entry.name.toLowerCase()),
		...(workbook.slicers?.caches ?? []).map((entry) => entry.name.toLowerCase()),
		...(workbook.slicers?.timelineCaches ?? []).map((entry) => entry.name.toLowerCase()),
		...workbook.definedNames.map((entry) => entry.name.toLowerCase()),
	]);
	const unique = (base: string): string => {
		if (!taken.has(base.toLowerCase())) return base;
		for (let n = 1; ; n++) {
			const next = `${base} ${n}`;
			if (!taken.has(next.toLowerCase()) && !taken.has(next.replace(/ /g, '_').toLowerCase()))
				return next;
		}
	};
	const name = unique(ref.field);
	const existing = workbook.slicers?.timelineCaches.find(
		(cache) =>
			cache.sourceName === ref.field &&
			timelineOnPivot(workbook, cache.name, sheet.sheetId, pivot.name),
	);
	const cacheName =
		existing?.name ??
		unique(`NativeTimeline_${ref.field.replace(/[^\p{L}\p{N}_]/gu, '_')}`).replace(/ /g, '_');
	const metrics = createGridMetrics(sheet, { zoom: 100 });
	let right = 0;
	for (const drawing of sheet.drawings)
		if (drawing.kind === 'slicer' || drawing.kind === 'timeline') {
			const box = anchorToPixelBox(sheet, drawing.anchor, metrics);
			right = Math.max(right, box.x + box.w);
		}
	const box = {
		x: Math.max(metrics.colLeft(pivot.location.end.col + 2), right + 10),
		y: metrics.rowTop(pivot.location.start.row),
		...TIMELINE_BOX,
	};
	const anchor = pixelBoxToAnchor(sheet, box, metrics, 'twoCell');
	const id =
		Math.max(
			1,
			...sheet.drawings.flatMap((d) =>
				'sourceXml' in d && d.sourceXml
					? [...d.sourceXml.matchAll(/<[\w:]*cNvPr\b[^>]*>/g)].flatMap((m) => {
							const id = /\sid="(\d+)"/.exec(m[0])?.[1];
							return id ? [Number(id)] : [];
						})
					: [],
			),
		) + 1;
	// The pivot cache identity goes on every report sharing the cache.
	const sheets = pivotCacheSheets(workbook, s, pivot.name);
	ctx.run(
		'Insert timeline',
		'annotations',
		[...sheets.map((sheet) => ({ kind: 'sheet' as const, sheet })), { kind: 'meta' }],
		() => {
			const book = cloneBook(workbook);
			const pivotCacheId = ensureSlicerCacheId(workbook, s, pivot);
			pivot.dirty = true;
			const cache: TimelineCache = {
				name: cacheName,
				sourceName: ref.field,
				pivotCacheId,
				pivots: [{ tabId: sheet.sheetId, name: pivot.name }],
				bounds,
				filterType: 'unknown',
				minimalRefreshVersion: 6,
				lastRefreshVersion: 6,
			};
			const timeline: Timeline = {
				name,
				cache: cacheName,
				caption: ref.field,
				level: 2,
				selectionLevel: 2,
				scrollPosition: toIsoDate(bounds.start),
				sheet: s,
			};
			if (!existing) {
				const range = pivotDateFilters(pivot).find((item) => item.field === ref.field);
				if (range) {
					cache.selection = {
						start: serialToIso(range.start, workbook.date1904),
						end: serialToIso(range.end, workbook.date1904),
					};
					cache.filterType = 'dateBetween';
				}
				book.timelineCaches.push(cache);
				workbook.definedNames.push({ name: cacheName, formula: '#N/A' });
			}
			book.timelines.push(timeline);
			book.dirty = true;
			workbook.slicers = book;
			sheet.drawings.push({
				kind: 'timeline',
				anchor,
				name,
				sourceXml: slicerFrameXml('timeline', name, id, anchor, {
					x: box.x * 9525,
					y: box.y * 9525,
					cx: box.w * 9525,
					cy: box.h * 9525,
				}),
			});
		},
		{ sheet: s },
	);
	return name;
}

/** The last view of a timeline also clears its date range from all connected reports. */
export function deleteTimeline(ctx: EditContext, name: string): void {
	const timeline = ctx.workbook.slicers?.timelines.find((entry) => entry.name === name);
	if (!timeline) throw new Error('The timeline is not available.');
	const cache = ctx.workbook.slicers?.timelineCaches.find((entry) => entry.name === timeline.cache);
	const shared = ctx.workbook.slicers?.timelines.some(
		(entry) => entry !== timeline && entry.cache === timeline.cache,
	);
	if (cache?.selection && !shared) {
		// Clearing the filter first keeps the report consistent with the removed timeline.
		setTimelineSelection(ctx, cache.name, null);
	}
	ctx.run(
		'Delete timeline',
		'annotations',
		[{ kind: 'workbook' }],
		() => removeTimelines(ctx.workbook, (entry) => entry.name === name),
		{},
	);
}
