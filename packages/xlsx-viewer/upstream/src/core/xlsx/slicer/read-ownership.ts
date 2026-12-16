import type { SlicerBook, Workbook } from '../model';
import { pivotKey, slicerCacheKept, timelineCacheKept } from './kept';

/** A single source part can list several widgets. A cache can also feed several parts,
 * and reports on the same pivot cache share its slicer identity. Keep a connected set
 * verbatim if any of its members cannot be rewritten together with the others. */
export function preservedConnections(
	workbook: Workbook,
	book: SlicerBook | undefined,
	carried: ReadonlySet<number>,
	unreadable: ReadonlySet<string>,
): { reports: Set<string>; caches: Set<string> } {
	const links = new Map<string, string[]>();
	const blocked = new Set<string>();
	function link(a: string, b: string) {
		for (const [from, to] of [
			[a, b],
			[b, a],
		] as const) {
			const list = links.get(from);
			if (list) list.push(to);
			else links.set(from, [to]);
		}
	}
	const report = (key: string) => 'report:' + key;
	const cache = (name: string) => 'cache:' + name;
	for (const name of unreadable) blocked.add(cache(name));
	for (const sheet of workbook.sheets) {
		for (const pivot of sheet.pivotTables ?? []) {
			if (pivot.slicerCacheId === undefined || pivot.cacheId === undefined) continue;
			const id = 'pivotCache:' + pivot.cacheId;
			link(id, report(pivotKey(sheet.sheetId, pivot.name)));
			if (carried.has(pivot.cacheId)) blocked.add(id);
		}
	}
	const definitions = new Set<string>();
	const views = new Set<string>();
	const frames = new Map<string, number>();
	const frame = (kind: string, sheet: number, name: string) => `${kind}:${sheet}:${name}`;
	for (const [index, sheet] of workbook.sheets.entries()) {
		for (const drawing of sheet.drawings) {
			if (drawing.kind !== 'slicer' && drawing.kind !== 'timeline') continue;
			const key = frame(drawing.kind, index, drawing.name);
			frames.set(key, (frames.get(key) ?? 0) + 1);
		}
	}
	const names = new Set<string>();
	for (const kind of ['slicer', 'timeline'] as const) {
		const entries = kind === 'slicer' ? book?.caches : book?.timelineCaches;
		const widgets = kind === 'slicer' ? book?.slicers : book?.timelines;
		const available = new Set<string>();
		for (const entry of entries ?? []) {
			const key = cache(entry.name);
			const valid =
				'source' in entry ? slicerCacheKept(workbook, entry) : timelineCacheKept(workbook, entry);
			if (!valid || definitions.has(key)) blocked.add(key);
			definitions.add(key);
			available.add(key);
			const source = 'source' in entry ? entry.source : entry;
			if ('pivots' in source)
				for (const ref of source.pivots) link(key, report(pivotKey(ref.tabId, ref.name)));
		}
		for (const view of widgets ?? []) {
			const key = cache(view.cache);
			const name = `widget:${kind}:${view.name}`;
			link(key, name);
			if (view.partName) link(key, 'part:' + view.partName);
			if (
				!available.has(key) ||
				names.has(name) ||
				frames.get(frame(kind, view.sheet, view.name)) !== 1
			)
				blocked.add(key);
			views.add(key);
			names.add(name);
		}
	}
	for (const key of definitions) if (!views.has(key)) blocked.add(key);
	// Set iteration visits newly added entries once, even when the references form cycles.
	for (const key of blocked) for (const neighbor of links.get(key) ?? []) blocked.add(neighbor);
	const reports = new Set<string>();
	const caches = new Set<string>();
	for (const key of blocked) {
		if (key.startsWith('report:')) reports.add(key.slice('report:'.length));
		if (key.startsWith('cache:')) caches.add(key.slice('cache:'.length));
	}
	return { reports, caches };
}
