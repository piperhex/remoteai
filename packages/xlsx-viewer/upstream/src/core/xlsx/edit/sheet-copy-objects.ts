// What Duplicate Sheet does with the slicers and timelines of the
// source sheet. The writer pairs a slicer or timeline with the sheet that draws it by name, so a
// frame copied under the source's name was written for both sheets, bound to the one cache: the
// live model had one slicer and a save and reload had two. The copy now gets its own slicers and
// timelines, with their own names and caches, bound to the copy's own table or PivotTable.
import type { Slicer, SlicerCache, Timeline, TimelineCache, Workbook, Worksheet } from '../model';
import { cloneBook } from '../slicer/book';
import { escapeAttr } from '../write/xml-out';
import { decodeXmlEntities } from '../../xml/lite-doc';

/** A frame's anchor XML with every `name` attribute that holds `from` set to `to`. */
function renameFrame(sourceXml: string, from: string, to: string): string {
	return sourceXml.replace(/(\sname=")([^"]*)(")/g, (all, open, value, close) =>
		(decodeXmlEntities(value) ?? value) === from ? `${open}${escapeAttr(to)}${close}` : all,
	);
}

const identifier = (text: string): string =>
	text.replace(/[^\p{L}\p{N}_]/gu, '_').replace(/^(\d)/, '_$1') || '_';

/** What the copy took from the source's tables and PivotTables, so its objects can follow them. */
export interface SheetCopyBindings {
	/** Source table id to the copy's table id. */
	tableIds: ReadonlyMap<number, number>;
	/** Source PivotTable name to the copy's PivotTable. */
	pivots: ReadonlyMap<string, string>;
}

/**
 * Replaces the slicer and timeline frames the clone took from `source` with frames of the copy's
 * own: a new slicer or timeline for each, with a unique name and a cache bound to the copy's table
 * or PivotTable. An object whose cache filters something on another sheet keeps that cache, and
 * only its name and frame are new. `copy` is about to be inserted at index `at`.
 */
export function copySlicerObjects(
	workbook: Workbook,
	source: Worksheet,
	copy: Worksheet,
	at: number,
	bindings: SheetCopyBindings,
): void {
	const framed = source.drawings.filter((d) => d.kind === 'slicer' || d.kind === 'timeline');
	copy.drawings = copy.drawings.filter((d) => d.kind !== 'slicer' && d.kind !== 'timeline');
	if (!framed.length) return;
	const book = cloneBook(workbook);
	const taken = new Set(
		[
			...book.slicers.map((entry) => entry.name),
			...book.timelines.map((entry) => entry.name),
			...book.caches.map((entry) => entry.name),
			...book.timelineCaches.map((entry) => entry.name),
			...workbook.definedNames.map((entry) => entry.name),
			...workbook.sheets.flatMap((sheet) =>
				sheet.drawings.flatMap((d) =>
					d.kind === 'slicer' || d.kind === 'timeline' ? [d.name] : [],
				),
			),
		].map((name) => name.toLowerCase()),
	);
	const unique = (base: string): string => {
		let name = base;
		for (let n = 1; taken.has(name.toLowerCase()); n++) name = `${base} ${n}`;
		taken.add(name.toLowerCase());
		return name;
	};
	const uniqueCache = (base: string): string => {
		const stem = base.replace(/_\d+$/, '') || base;
		let name = stem;
		for (let n = 1; taken.has(name.toLowerCase()); n++) name = `${stem}_${n}`;
		taken.add(name.toLowerCase());
		return name;
	};
	// A dashboard can control many reports. If any were copied, scope the new control to
	// those copies. A dashboard with only remote reports remains another view of its cache.
	const copiedPivots = new Map(copy.pivotTables?.map((pivot) => [pivot.name, pivot]));
	const copyTargets = (refs: TimelineCache['pivots']) => {
		const pivots: TimelineCache['pivots'] = [];
		let pivotCacheId: number | undefined;
		for (const ref of refs) {
			if (ref.tabId !== source.sheetId) continue;
			const name = bindings.pivots.get(ref.name);
			const pivot = name && copiedPivots.get(name);
			if (
				!pivot ||
				pivot.slicerCacheId === undefined ||
				(pivotCacheId !== undefined && pivotCacheId !== pivot.slicerCacheId)
			)
				throw new Error('Connected PivotTables must share the same data cache.');
			pivotCacheId = pivot.slicerCacheId;
			pivots.push({ tabId: copy.sheetId, name: pivot.name });
		}
		return pivotCacheId === undefined ? undefined : { pivotCacheId, pivots };
	};
	const newCaches = new Map<string, string>();
	const addCacheName = (cacheName: string, next: string) => {
		newCaches.set(cacheName, next);
		const named = workbook.definedNames.find((entry) => entry.name === cacheName);
		workbook.definedNames.push(
			named ? { ...structuredClone(named), name: next } : { name: next, formula: '#N/A' },
		);
	};

	/** The cache the copy's slicer uses: a new one on the copy's table or PivotTable, or the shared one. */
	const slicerCacheFor = (cache: SlicerCache): string => {
		const known = newCaches.get(cache.name);
		if (known) return known;
		let next: SlicerCache | undefined;
		const origin = cache.source;
		if (origin.kind === 'table') {
			const tableId = bindings.tableIds.get(origin.tableId);
			if (tableId !== undefined)
				next = { ...structuredClone(cache), source: { ...origin, tableId } };
		} else {
			const targets = copyTargets(origin.pivots);
			if (targets) next = { ...structuredClone(cache), source: { kind: 'pivot', ...targets } };
		}
		if (!next) return cache.name;
		next.name = uniqueCache(`Slicer_${identifier(cache.sourceName)}`);
		delete next.uid;
		delete next.partName;
		book.caches.push(next);
		addCacheName(cache.name, next.name);
		return next.name;
	};

	const timelineCacheFor = (cache: TimelineCache): string => {
		const known = newCaches.get(cache.name);
		if (known) return known;
		const targets = copyTargets(cache.pivots);
		if (!targets) return cache.name;
		const next: TimelineCache = {
			...structuredClone(cache),
			name: uniqueCache(`NativeTimeline_${identifier(cache.sourceName)}`),
			...targets,
		};
		delete next.uid;
		delete next.partName;
		book.timelineCaches.push(next);
		addCacheName(cache.name, next.name);
		return next.name;
	};

	for (const frame of framed) {
		if (frame.kind === 'slicer') {
			const slicer = book.slicers.find((entry) => entry.name === frame.name);
			const cache = slicer && book.caches.find((entry) => entry.name === slicer.cache);
			if (!slicer || !cache) continue;
			const name = unique(slicer.name);
			const next: Slicer = {
				...structuredClone(slicer),
				name,
				cache: slicerCacheFor(cache),
				sheet: at,
			};
			delete next.uid;
			delete next.partName;
			book.slicers.push(next);
			copy.drawings.push({
				...structuredClone(frame),
				name,
				sourceXml: renameFrame(frame.sourceXml, frame.name, name),
			});
		} else {
			const timeline = book.timelines.find((entry) => entry.name === frame.name);
			const cache = timeline && book.timelineCaches.find((entry) => entry.name === timeline.cache);
			if (!timeline || !cache) continue;
			const name = unique(timeline.name);
			const next: Timeline = {
				...structuredClone(timeline),
				name,
				cache: timelineCacheFor(cache),
				sheet: at,
			};
			delete next.uid;
			delete next.partName;
			book.timelines.push(next);
			copy.drawings.push({
				...structuredClone(frame),
				name,
				sourceXml: renameFrame(frame.sourceXml, frame.name, name),
			});
		}
	}
	book.dirty = true;
	workbook.slicers = book;
}
