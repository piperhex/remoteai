import { elements, parseXml } from '../../xml/index';
import type { SlicerBook, Workbook, Worksheet } from '../model';
import { pivotValueKey } from '../pivot/data';
import { hiddenItemKeys } from '../pivot/item-filters';
import { isWorkbookTooLargeError } from '../read/limits';
import type { SourceIndex } from '../read/package';
import { pivotByRef } from '../slicer/connections';
import { slicerCacheKept, timelineCacheKept } from '../slicer/kept';
import { SLICER_RELATIONSHIPS as REL } from '../slicer/read';
import { parseTimeline, parseTimelineCache } from '../slicer/read-timelines';
import type { BinaryCache } from './pivot-cache';
import { readBinarySlicerCache, readBinarySlicers, type BinarySlicerCache } from './slicer-records';

/** The writer rebuilds the slicer items from the pivot's filters. Only use it
 * when the source cache and the report agree about the selected records. */
function matchesSelection(
	workbook: Workbook,
	{ cache, hidden, itemCount }: BinarySlicerCache,
	caches: ReadonlyMap<number, BinaryCache> | undefined,
): boolean {
	if (!slicerCacheKept(workbook, cache)) return false;
	const { source, sourceName } = cache;
	if (source.kind === 'table') {
		for (const sheet of workbook.sheets) {
			const table = sheet.tables.find((t) => t.id === source.tableId);
			if (table)
				return table.columns.some(
					(column) => column.sourceId === source.column && column.name === sourceName,
				);
		}
		return false;
	}
	const pivot = pivotByRef(workbook, source.pivots[0]!)?.pivot;
	if (pivot?.cacheId === undefined || !hidden) return false;
	const dictionary = caches?.get(pivot.cacheId)?.fields.find((f) => f.name === sourceName)?.items;
	if (!dictionary || itemCount !== dictionary.length) return false;
	const keys = hiddenItemKeys(pivot, sourceName);
	if (hidden.length !== keys.size) return false;
	for (const index of hidden) {
		const value = dictionary[index];
		if (value === undefined || !keys.delete(pivotValueKey(value))) return false;
	}
	return !keys.size;
}

function unique<T extends { name: string }>(items: T[]): T[] {
	const seen = new Set<string>();
	const duplicated = new Set<string>();
	for (const item of items) {
		const name = item.name.toLowerCase();
		if (seen.has(name)) duplicated.add(name);
		seen.add(name);
	}
	return items.filter((item) => !duplicated.has(item.name.toLowerCase()));
}

/** XLSB uses binary slicer definitions and XML timeline parts. Neither can
 * reuse the binary workbook's part paths or relationship ids in an XML copy. */
export function loadBinarySlicers(
	workbook: Workbook,
	source: SourceIndex,
	bookPart: string,
	sheets: ReadonlyMap<Worksheet, string>,
	caches: ReadonlyMap<number, BinaryCache> | undefined,
	max: number,
	warn: (message: string) => void,
): void {
	const book: SlicerBook = {
		dirty: true,
		caches: [],
		slicers: [],
		timelineCaches: [],
		timelines: [],
	};
	const claimed = new Set<string>();
	let remaining = max;
	const reserve = (size: number) => {
		if (size > remaining) throw new Error('Slicer conversion limit reached.');
		remaining -= size;
	};
	let omitted = false;
	const read = (owner: string, sheet?: number) => {
		for (const rel of source.rels(owner).values()) {
			const cache = sheet === undefined;
			const slicer = rel.type === (cache ? REL.slicerCache : REL.slicer);
			const timeline = rel.type === (cache ? REL.timelineCache : REL.timeline);
			if (!slicer && !timeline) continue;
			try {
				const path = source.target(owner, rel);
				if (!path || claimed.has(path) || source.rels(path).size)
					throw new Error('Missing or shared slicer part.');
				claimed.add(path);
				if (slicer) {
					const bytes = source.bytes(path);
					if (!bytes) throw new Error('Missing slicer data.');
					if (sheet === undefined) {
						const entry = readBinarySlicerCache(bytes, path, max);
						const source = entry.cache.source;
						reserve(
							1 + (source.kind === 'pivot' ? source.pivots.length : 0) + (entry.itemCount ?? 0),
						);
						if (matchesSelection(workbook, entry, caches)) book.caches.push(entry.cache);
						else omitted = true;
					} else {
						const views = readBinarySlicers(bytes, path, max, sheet);
						reserve(views.length);
						for (const view of views) book.slicers.push(view);
					}
					continue;
				}
				const xml = source.text(path);
				if (!xml) throw new Error('Missing timeline data.');
				const root = parseXml(xml, {
					label: 'Timeline',
					limits: { maxNodes: max },
				}).documentElement;
				if (root.namespaceURI !== 'http://schemas.microsoft.com/office/spreadsheetml/2010/11/main')
					throw new Error('Unexpected timeline namespace.');
				if (sheet === undefined) {
					const entry = parseTimelineCache(xml, path);
					reserve(1 + (entry?.pivots.length ?? 0));
					if (!entry || !timelineCacheKept(workbook, entry))
						throw new Error('Missing timeline report.');
					delete entry.partName;
					book.timelineCaches.push(entry);
				} else {
					if (root.localName !== 'timelines') throw new Error('Invalid timeline list.');
					for (const node of elements(root)) {
						const view = node.localName === 'timeline' && parseTimeline(node, sheet, path);
						if (
							!view ||
							![view.level, view.selectionLevel].every(
								(n) => Number.isInteger(n) && n >= 0 && n <= 3,
							)
						) {
							omitted = true;
							continue;
						}
						delete view.partName;
						reserve(1);
						book.timelines.push(view);
					}
				}
			} catch (error) {
				if (
					isWorkbookTooLargeError(error) ||
					(error instanceof Error && error.name === 'XmlLimitError')
				)
					throw error;
				omitted = true;
			}
		}
	};
	read(bookPart);
	for (const [index, sheet] of workbook.sheets.entries()) {
		const part = sheets.get(sheet);
		if (part) read(part, index);
	}
	const frames = new Map<string, number>();
	const key = (kind: string, index: number, name: string) => `${kind}:${index}:${name}`;
	for (const [i, sheet] of workbook.sheets.entries())
		for (const object of sheet.drawings) {
			if (object.kind !== 'slicer' && object.kind !== 'timeline') continue;
			const id = key(object.kind, i, object.name);
			frames.set(id, (frames.get(id) ?? 0) + 1);
		}
	const total = () =>
		book.caches.length + book.timelineCaches.length + book.slicers.length + book.timelines.length;
	const before = total();
	const admitted = new Set<string>();
	function match<
		C extends { name: string },
		V extends { name: string; sheet: number; cache: string },
	>(kind: string, definitions: C[], widgets: V[]): [C[], V[]] {
		const candidates = unique(definitions);
		const names = new Set(candidates.map((entry) => entry.name));
		const used = new Set<string>();
		const views = unique(widgets).filter((view) => {
			const id = key(kind, view.sheet, view.name);
			if (frames.get(id) !== 1 || !names.has(view.cache)) return false;
			admitted.add(id);
			used.add(view.cache);
			return true;
		});
		return [candidates.filter((entry) => used.has(entry.name)), views];
	}
	[book.caches, book.slicers] = match('slicer', book.caches, book.slicers);
	[book.timelineCaches, book.timelines] = match('timeline', book.timelineCaches, book.timelines);
	for (const [i, sheet] of workbook.sheets.entries())
		sheet.drawings = sheet.drawings.filter(
			(object) =>
				(object.kind !== 'slicer' && object.kind !== 'timeline') ||
				admitted.has(key(object.kind, i, object.name)),
		);
	if (admitted.size) {
		workbook.slicers = book;
		const names = new Set(workbook.definedNames.map((n) => n.name.toLowerCase()));
		for (const { name } of [...book.caches, ...book.timelineCaches]) {
			if (names.has(name.toLowerCase())) continue;
			names.add(name.toLowerCase());
			workbook.definedNames.push({ name, formula: '#N/A' });
		}
	}
	if (omitted || total() !== before || frames.size !== admitted.size) {
		if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
		warn(
			'Some slicers or timelines could not be converted with their filters. Keep the original .xlsb file.',
		);
	}
}
