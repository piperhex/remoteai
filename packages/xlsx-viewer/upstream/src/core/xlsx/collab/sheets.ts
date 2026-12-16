// Sheet identity and order in a shared workbook. Sheets are keyed by an id minted by the peer
// that added them, so concurrent adds never collide and a rename or move keeps the key. Order is
// a fractional `order` per sheet (concurrent moves of different sheets both apply); names and
// `sheetId`s that collide after concurrent adds are made unique deterministically on read.
import type * as Y from 'yjs';
import { putCell } from '../cells';
import type { Color, SheetState, Workbook, Worksheet } from '../model';
import { moveAddedSheetBinding } from '../document-modules';
import { PartIds } from './keyed';
import { childMap, isRecord } from './schema';

export interface SheetEntry {
	key: string;
	map: Y.Map<unknown>;
	/** Effective (de-duplicated) name and sheetId. */
	name: string;
	sheetId: number;
	order: number;
	state: SheetState;
	tabColor?: Color;
	defaultRowHeight?: number;
	defaultColWidth?: number;
	threadedCommentsXml?: string;
}

const STATES: readonly SheetState[] = ['visible', 'hidden', 'veryHidden'];
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Valid sheets in display order, with names and sheetIds made unique. */
export function sheetEntries(sheets: Y.Map<unknown>): SheetEntry[] {
	const out: SheetEntry[] = [];
	for (const key of [...sheets.keys()].sort()) {
		const map = childMap(sheets, key);
		const props = map && childMap(map, 'props');
		const name = props?.get('name');
		if (!map || !props || typeof name !== 'string' || !name || name.length > 31) continue;
		const sheetId = props.get('sheetId');
		const order = props.get('order');
		const state = props.get('state');
		const entry: SheetEntry = {
			key,
			map,
			name,
			sheetId:
				isNumber(sheetId) && Number.isInteger(sheetId) && sheetId > 0 && sheetId <= 0xffffffff
					? sheetId
					: 0,
			order: isNumber(order) ? order : 0,
			state: STATES.includes(state as SheetState) ? (state as SheetState) : 'visible',
		};
		const tab = props.get('tab');
		if (isRecord(tab)) entry.tabColor = structuredClone(tab) as Color;
		const rh = props.get('rh');
		if (isNumber(rh) && rh > 0) entry.defaultRowHeight = rh;
		const cw = props.get('cw');
		if (isNumber(cw) && cw > 0) entry.defaultColWidth = cw;
		const commentsXml = props.get('threadedCommentsXml');
		if (typeof commentsXml === 'string' && commentsXml.length <= 1_048_576)
			entry.threadedCommentsXml = commentsXml;
		out.push(entry);
	}
	// Collisions are resolved in key order so a later move or rename never flips who wins.
	const ids = new Set<number>();
	const names = new Set<string>();
	const reserved = new Set(out.map((entry) => entry.sheetId));
	let maxId = out.reduce((max, e) => Math.max(max, e.sheetId), 0);
	for (const entry of out) {
		if (!entry.sheetId || ids.has(entry.sheetId)) {
			do maxId = maxId < 0xffffffff ? maxId + 1 : 1;
			while (reserved.has(maxId) || ids.has(maxId));
			entry.sheetId = maxId;
		}
		ids.add(entry.sheetId);
		if (names.has(entry.name.toLowerCase())) {
			const base = entry.name.slice(0, 26);
			let n = 2;
			while (names.has(`${base} (${n})`.toLowerCase())) n++;
			entry.name = `${base} (${n})`;
		}
		names.add(entry.name.toLowerCase());
	}
	return out.sort((a, b) => a.order - b.order || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** Remembers which shared key each local sheet object has. */
export class SheetKeys {
	private readonly byObject = new WeakMap<Worksheet, string>();
	// The room carries neither the original package parts nor VBA bindings.
	// Retain their local metadata for a shared Undo of Delete Sheet. A new
	// sheet with the same display name or numeric id has a different key.
	private readonly live = new Map<string, Worksheet>();
	private readonly removed = new Map<string, Worksheet>();
	private counter = 0;
	private readonly partIds = new Map<string, PartIds>();

	constructor(private readonly clientId: number) {}

	remember(sheet: Worksheet, key: string): void {
		this.byObject.set(sheet, key);
		this.live.set(key, sheet);
		this.removed.delete(key);
	}

	/** Take the snapshot at deletion, after the last local edit. The room
	 * restores ordinary cells. Keep cells whose package-local metadata
	 * cannot be reconstructed from a peer's value or picture hash. */
	keepOnly(keys: ReadonlySet<string>): void {
		for (const [key, sheet] of this.live) {
			if (keys.has(key)) continue;
			this.live.delete(key);
			const saved: Worksheet = { ...sheet, rows: new Map() };
			for (const [row, cells] of sheet.rows) {
				for (const [col, cell] of cells) {
					if (
						cell.cellMetadata !== undefined ||
						cell.valueMetadata !== undefined ||
						cell.inCellPicture
					)
						putCell(saved, row, col, cell);
				}
			}
			if (sheet.partName || sheet.codeName || sheet.carriedSheet || saved.rows.size)
				this.removed.set(key, saved);
		}
	}

	restore(entry: SheetEntry, book?: Workbook): Worksheet | undefined {
		const saved = this.removed.get(entry.key);
		if (!saved) return;
		if (saved.sheetId === entry.sheetId) return saved;
		if (book && moveAddedSheetBinding(book, saved, entry.sheetId)) return saved;
	}

	/** Item identity of a keyed part of the sheet with `sheetKey`. */
	ids(sheetKey: string, part: string): PartIds {
		const id = `${sheetKey}/${part}`;
		let ids = this.partIds.get(id);
		if (!ids) this.partIds.set(id, (ids = new PartIds()));
		return ids;
	}

	/** A new key for a part item, unique to this peer. */
	mint(): string {
		return `${this.clientId.toString(36)}-${(this.counter++).toString(36)}`;
	}

	/** The key of a known sheet object, else of the shared sheet with its sheetId. */
	find(sheet: Worksheet, entries: readonly SheetEntry[]): string | undefined {
		const known = this.byObject.get(sheet);
		if (known !== undefined) return known;
		const match = entries.find((entry) => entry.sheetId === sheet.sheetId)?.key;
		if (match !== undefined) this.remember(sheet, match);
		return match;
	}

	/** The sheet's key, minting a new one for a sheet the room does not know. */
	resolve(
		sheet: Worksheet,
		entries: readonly SheetEntry[],
		taken: Y.Map<unknown>,
		refresh = false,
	): string {
		const found = this.find(sheet, entries);
		if (found !== undefined && taken.has(found)) {
			if (refresh) this.remember(sheet, found);
			return found;
		}
		let key: string;
		do key = `${this.clientId.toString(36)}-${(this.counter++).toString(36)}`;
		while (taken.has(key));
		this.remember(sheet, key);
		return key;
	}
}

/**
 * New `order` values that make `current` (orders in the wanted sequence, undefined for new
 * sheets) increasing while moving as few sheets as possible: the longest increasing run stays.
 */
export function reorder(current: readonly (number | undefined)[]): Map<number, number> {
	const n = current.length;
	const len = new Array<number>(n).fill(0);
	const prev = new Array<number>(n).fill(-1);
	let best = -1;
	for (let i = 0; i < n; i++) {
		const v = current[i];
		if (v === undefined) continue;
		len[i] = 1;
		for (let j = 0; j < i; j++) {
			const u = current[j];
			if (u !== undefined && u < v && (len[j] ?? 0) + 1 > (len[i] ?? 0)) {
				len[i] = (len[j] ?? 0) + 1;
				prev[i] = j;
			}
		}
		if (best < 0 || (len[i] ?? 0) > (len[best] ?? 0)) best = i;
	}
	const keep = new Set<number>();
	for (let i = best; i >= 0; i = prev[i] ?? -1) keep.add(i);
	const out = new Map<number, number>();
	let low = 0;
	for (let i = 0; i < n; i++) {
		if (keep.has(i)) {
			low = current[i] ?? low;
			continue;
		}
		let high: number | undefined;
		for (let j = i + 1; j < n; j++)
			if (keep.has(j)) {
				high = current[j];
				break;
			}
		const value = high === undefined ? low + 1 : (low + high) / 2;
		if (high !== undefined && !(value > low && value < high)) {
			// Out of precision between neighbours: renumber everything.
			out.clear();
			current.forEach((_v, k) => out.set(k, k + 1));
			return out;
		}
		out.set(i, value);
		low = value;
	}
	return out;
}
