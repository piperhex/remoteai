// Collects what a remote transaction touched from Yjs deep events, so applying it to the model
// visits only the changed cells, rows and sheets. Events must be read inside the observer.
import type * as Y from 'yjs';
import { cacheAddress } from './cached-cell';
import type { SharedTop } from './schema';
import { SETTING_KEYS } from './settings';

export interface SheetDirty {
	full: boolean;
	rows: Set<string>;
	cols: boolean;
	merges: boolean;
	/** Sheet settings (filter, view, page setup, protection; settings.ts) changed. */
	settings: boolean;
	cells: Set<string>;
	/** Object-list parts (comments, rules, tables, charts, ...) that changed. */
	parts: Set<string>;
}

export interface Dirty {
	/** Re-read everything (the workbook settings changed, or a room is adopted). */
	all: boolean;
	/** Sheets were added, removed, renamed, moved or changed properties. */
	list: boolean;
	names: boolean;
	/** Workbook settings (document properties, structure protection) changed. */
	book: boolean;
	sheets: Map<string, SheetDirty>;
}

export const emptyDirty = (all = false): Dirty => ({
	all,
	list: false,
	names: false,
	book: false,
	sheets: new Map(),
});

export const isDirty = (dirty: Dirty): boolean =>
	dirty.all || dirty.list || dirty.names || dirty.book || dirty.sheets.size > 0;

function sheetDirty(dirty: Dirty, key: string): SheetDirty {
	let entry = dirty.sheets.get(key);
	if (!entry) {
		entry = {
			full: false,
			rows: new Set(),
			cols: false,
			merges: false,
			settings: false,
			cells: new Set(),
			parts: new Set(),
		};
		dirty.sheets.set(key, entry);
	}
	return entry;
}

type AnyEvent = Y.YEvent<Y.AbstractType<unknown>>;

const changedKeys = (event: AnyEvent): string[] => [...event.changes.keys.keys()];

/** Records the events of one observed top-level map. */
export function collectDirty(dirty: Dirty, top: SharedTop, events: AnyEvent[]): void {
	if (top === 'styles') return; // Formats are content-addressed and read on demand.
	if (top === 'meta') {
		dirty.all = true;
		return;
	}
	if (top === 'names') {
		dirty.names = true;
		return;
	}
	if (top === 'book') {
		dirty.book = true;
		return;
	}
	if (top !== 'sheets') {
		// A part map shared by all sheets: the key prefix names the sheet.
		for (const event of events)
			for (const key of changedKeys(event)) {
				const sheet = key.slice(0, Math.max(0, key.indexOf('/')));
				if (sheet) sheetDirty(dirty, sheet).parts.add(top);
			}
		return;
	}
	for (const event of events) {
		const path = event.path;
		const key = path[0];
		const part = path[1];
		if (key === undefined) {
			dirty.list = true;
			for (const changed of changedKeys(event)) sheetDirty(dirty, changed).full = true;
			continue;
		}
		const entry = sheetDirty(dirty, String(key));
		if (part === undefined || path.length > 2) entry.full = true;
		else if (part === 'props')
			for (const k of changedKeys(event)) {
				if (SETTING_KEYS.has(k)) entry.settings = true;
				else dirty.list = true;
			}
		else if (part === 'cells')
			for (const k of changedKeys(event)) entry.cells.add(cacheAddress(k) ?? k);
		else if (part === 'rows') for (const k of changedKeys(event)) entry.rows.add(k);
		else if (part === 'cols') entry.cols = true;
		else if (part === 'merges') entry.merges = true;
		else entry.full = true;
	}
}
