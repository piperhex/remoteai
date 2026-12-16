import { elements, parseXml } from '../../xml/index';
import type { SlicerBook, UnsupportedDrawingObject, Workbook } from '../model';
import type { SourceIndex } from '../read/package';
import { parseSlicer, parseSlicerCache } from './read-slicers';
import { parseTimeline, parseTimelineCache } from './read-timelines';
import { readTableFilteredRows } from './table-filter';
import { pivotKey } from './kept';

export const SLICER_RELATIONSHIPS = {
	slicer: 'http://schemas.microsoft.com/office/2007/relationships/slicer',
	slicerCache: 'http://schemas.microsoft.com/office/2007/relationships/slicerCache',
	timeline: 'http://schemas.microsoft.com/office/2011/relationships/timeline',
	timelineCache: 'http://schemas.microsoft.com/office/2011/relationships/timelineCache',
} as const;

export { pivotKey } from './kept';

/** What reading found, for the PivotTable reader: which pivots slicers may stay attached to. */
export interface SlicerRefs {
	/** Cache names used by a sheet part that must stay verbatim. */
	unreadable: Set<string>;
	/** Pivots some unmodelled slicer, timeline or cache points at. */
	blocked: Set<string>;
}

function rawPivotRefs(xml: string | undefined): string[] {
	if (!xml) return [];
	try {
		const root = parseXml(xml).documentElement;
		const list = elements(root).find((node) => node.localName === 'pivotTables');
		return list
			? elements(list).map((node) =>
					pivotKey(Number(node.getAttribute('tabId')), node.getAttribute('name') ?? ''),
				)
			: [];
	} catch {
		return [];
	}
}

/** Reads the slicer and timeline parts into `workbook.slicers`; unreadable ones stay verbatim. */
export function readSlicers(workbook: Workbook, source: SourceIndex): SlicerRefs {
	const refs: SlicerRefs = { unreadable: new Set(), blocked: new Set() };
	const bookPart = source.workbookPart();
	if (!bookPart) return refs;
	const book: SlicerBook = { caches: [], slicers: [], timelineCaches: [], timelines: [] };
	for (const rel of source.rels(bookPart).values()) {
		const target = source.target(bookPart, rel);
		const xml = target ? source.text(target) : undefined;
		if (!target || !xml) continue;
		if (rel.type === SLICER_RELATIONSHIPS.slicerCache) {
			const cache = parseSlicerCache(xml, target);
			if (cache) {
				book.caches.push(cache);
				continue;
			}
		} else if (rel.type === SLICER_RELATIONSHIPS.timelineCache) {
			const cache = parseTimelineCache(xml, target);
			if (cache) {
				book.timelineCaches.push(cache);
				continue;
			}
		} else continue;
		for (const ref of rawPivotRefs(xml)) refs.blocked.add(ref);
	}
	const unmodeledParts = new Set<string>();
	workbook.sheets.forEach((sheet, index) => {
		if (!sheet.partName) return;
		for (const rel of source.rels(sheet.partName).values()) {
			const target = source.target(sheet.partName, rel);
			const xml = target ? source.text(target) : undefined;
			if (!target || !xml) continue;
			const isSlicers = rel.type === SLICER_RELATIONSHIPS.slicer;
			if (!isSlicers && rel.type !== SLICER_RELATIONSHIPS.timeline) continue;
			const names: string[] = [];
			try {
				const entries = elements(parseXml(xml).documentElement);
				for (const node of entries) {
					const name = node.getAttribute('cache');
					if (name) names.push(name);
				}
				for (const node of entries) {
					if (isSlicers) {
						const slicer = parseSlicer(node, index, target);
						if (!slicer) throw new Error('Unreadable slicer');
						book.slicers.push(slicer);
					} else {
						const timeline = parseTimeline(node, index, target);
						if (!timeline) throw new Error('Unreadable timeline');
						book.timelines.push(timeline);
					}
				}
			} catch {
				unmodeledParts.add(target);
				for (const name of names) refs.unreadable.add(name);
			}
		}
	});
	// A part is modelled whole or kept whole: drop what it listed when any entry was unreadable.
	book.slicers = book.slicers.filter((s) => !unmodeledParts.has(s.partName ?? ''));
	book.timelines = book.timelines.filter((t) => !unmodeledParts.has(t.partName ?? ''));
	if (
		book.caches.length ||
		book.slicers.length ||
		book.timelineCaches.length ||
		book.timelines.length
	)
		workbook.slicers = book;
	readTableFilteredRows(workbook);
	return refs;
}

/** Restores a frame whose slicer cannot be edited to an honest "not shown" placeholder. */
function placeholder(
	frame: { anchor: UnsupportedDrawingObject['anchor']; sourceXml: string },
	kind: string,
): UnsupportedDrawingObject {
	return {
		kind: 'unsupported',
		anchor: frame.anchor,
		description: kind,
		sourceXml: frame.sourceXml,
	};
}

/**
 * After tables and PivotTables are read: keep only slicers and timelines whose target is an
 * editable table column or an admitted PivotTable; the rest are kept verbatim and drawn as
 * placeholders.
 */
export function settleSlicers(
	workbook: Workbook,
	warn: (message: string) => void,
	preserved: ReadonlySet<string>,
): void {
	const book = workbook.slicers;
	if (!book) return;
	book.caches = book.caches.filter((entry) => !preserved.has(entry.name));
	book.timelineCaches = book.timelineCaches.filter((entry) => !preserved.has(entry.name));
	book.slicers = book.slicers.filter((entry) => !preserved.has(entry.cache));
	book.timelines = book.timelines.filter((entry) => !preserved.has(entry.cache));
	const slicers = new Set(book.slicers.map((entry) => entry.name));
	const timelines = new Set(book.timelines.map((entry) => entry.name));
	let dropped = false;
	for (const sheet of workbook.sheets)
		sheet.drawings = sheet.drawings.map((drawing) => {
			if (drawing.kind !== 'slicer' && drawing.kind !== 'timeline') return drawing;
			const modeled =
				drawing.kind === 'slicer' ? slicers.has(drawing.name) : timelines.has(drawing.name);
			if (modeled) return drawing;
			dropped = true;
			return placeholder(drawing, drawing.kind);
		});
	if (dropped)
		warn(
			'Some slicers or timelines are kept but not shown: their table, PivotTable or data source is not supported.',
		);
	if (!book.caches.length && !book.timelineCaches.length) delete workbook.slicers;
}
