// Shared document to model, in place: only what a transaction touched is re-read, the sheet
// objects the views hold stay the same, and everything the shared schema does not carry (shapes,
// form controls, zoom and scroll position, theme, calculation settings) is left as it was.
import { type CellRange, formatAddress, parseAddress } from '../address';
import { deleteCell, forEachCell, getCell, putCell } from '../cells';
import { moveAddedSheetBinding } from '../document-modules';
import type { ExternalChange } from '../edit/external';
import { isSpilledCell } from '../formula/spill';
import type { Workbook, Worksheet } from '../model';
import { createWorksheet } from '../workbook';
import { PictureBridge } from './cell-pictures';
import { decodeCell, encodeCell } from './codec';
import { readSharedCell } from './cached-cell';
import type { Dirty } from './dirty';
import { applyColumns, applyMerges, applyRows } from './lines';
import { readNames } from './names';
import { LIST_PARTS, type SharedWorkbook, childMap, isRecord, jsonEqual } from './schema';
import { applySheetParts } from './sheet-parts';
import { applySettings } from './settings';
import { applyBook } from './book';
import { partHost } from './write';
import type { LeftOutValue } from '../../collab/refusal';

/** Whether the room's writers share the object-list parts (see write.ts). */
const sharesParts = (shared: SharedWorkbook): boolean => shared.meta.get('parts') === 1;
/** Whether they share ink too: until then each peer keeps its own (an older build's room). */
const sharesInk = (shared: SharedWorkbook): boolean => shared.meta.get('ink') === 1;
/** Whether they share sheet and workbook settings and floating pictures (settings.ts, book.ts). */
const sharesSettings = (shared: SharedWorkbook): boolean => shared.meta.get('settings') === 1;
/**
 * Rooms whose writers share PivotTables, and pictures, are stamped too, so an older room never
 * clears them.
 */
function listedParts(
	shared: SharedWorkbook,
	parts: ReadonlySet<string> | undefined,
): ReadonlySet<string> | undefined {
	const skip = new Set<string>();
	if (shared.meta.get('pivots') !== 1) skip.add('pivots');
	if (!sharesSettings(shared)) skip.add('pictures');
	if (!skip.size) return parts;
	return new Set([...(parts ?? LIST_PARTS)].filter((part) => !skip.has(part)));
}
import { type SheetEntry, type SheetKeys, sheetEntries } from './sheets';
import { StyleBridge } from './styles';

type Touched = { sheet: number; row: number; col: number };

/**
 * Applies `dirty` to the workbook; undefined when nothing in the model changed. Each value a peer
 * wrote that fails its field's check is left out and told to `refuse`.
 */
export function applyShared(
	shared: SharedWorkbook,
	keys: SheetKeys,
	workbook: Workbook,
	dirty: Dirty,
	label = 'Remote change',
	refuse?: (value: LeftOutValue) => void,
): ExternalChange | undefined {
	const defaultKey = shared.meta.get('defaultStyle');
	const styles = new StyleBridge(workbook, shared.styles, String(defaultKey ?? ''), false);
	const pictures = new PictureBridge(workbook, shared.media, false);
	const entries = sheetEntries(shared.sheets);
	let structural = false;
	const completeList = entries.length === shared.sheets.size;
	if (dirty.all || dirty.list) {
		if (!completeList) refuse?.({ part: 'sheets', field: 'entry' });
		else structural = applyList(workbook, keys, entries);
	}
	const date1904 = shared.meta.get('date1904');
	if (dirty.all && typeof date1904 === 'boolean') workbook.date1904 = date1904;

	const indexOf = new Map<string, number>();
	workbook.sheets.forEach((sheet, index) => {
		const key = keys.find(sheet, entries);
		if (key !== undefined) indexOf.set(key, index);
	});
	const touched: Touched[] = [];
	const ranges: CellRange[] = [];
	const sheetsTouched = new Set<number>();
	const visit = dirty.all ? entries.map((e) => e.key) : [...dirty.sheets.keys()];
	for (const key of visit) {
		const index = indexOf.get(key);
		const sheet = index === undefined ? undefined : workbook.sheets[index];
		const map = childMap(shared.sheets, key);
		if (!sheet || index === undefined || !map) continue;
		// Chart sheets and XLM sheets have no grid. The only shared changes
		// we can save for them are workbook-level tab properties.
		if (sheet.carriedSheet) continue;
		const part = dirty.sheets.get(key);
		const full = dirty.all || !part || part.full;
		const rows = childMap(map, 'rows');
		if (rows && (full || part.rows.size)) {
			applyRows(sheet, rows, styles.idOf, full ? undefined : part.rows);
			structural = true;
		}
		const cols = childMap(map, 'cols');
		if (cols && (full || part.cols)) {
			applyColumns(sheet, cols, styles.idOf);
			structural = true;
		}
		const merges = childMap(map, 'merges');
		if (merges && (full || part.merges)) {
			applyMerges(sheet, merges);
			sheetsTouched.add(index);
		}
		const props = childMap(map, 'props');
		if (
			props &&
			sharesSettings(shared) &&
			(full || part.settings) &&
			applySettings(props, sheet, (field) => refuse?.({ part: 'settings', field }))
		) {
			// A filter, frozen panes or page setup change the layout views draw.
			structural = true;
			sheetsTouched.add(index);
		}
		if (
			sharesParts(shared) &&
			applySheetParts(
				sheet,
				partHost(shared, keys, key, pictures, refuse),
				listedParts(shared, full ? undefined : part.parts),
				{ ink: sharesInk(shared) },
			)
		)
			sheetsTouched.add(index);
		const cells = childMap(map, 'cells');
		if (!cells) continue;
		const put = (address: string): void => {
			const at = parseAddress(address);
			if (!at || formatAddress(at) !== address) return;
			const raw = readSharedCell(cells, address);
			const local = getCell(sheet, at.row, at.col);
			const previous = local && encodeCell(local, styles.keyOf, pictures.refOf);
			if (local && jsonEqual(previous, raw)) return;
			const cell = raw === undefined ? undefined : decodeCell(raw, styles.idOf, pictures.pictureOf);
			if (!cell && cells.has(address)) {
				// An unreadable replacement is not a deletion.
				refuse?.({ part: 'cells', field: 'entry' });
				return;
			}
			if (cell) {
				if (isRecord(raw) && raw.p !== undefined && !cell.inCellPicture) {
					refuse?.({ part: 'cells', field: 'picture' });
					if (local) return;
				}
				// A style-only change carries no package-local metadata ids. Keep
				// rich values, cell metadata and unshared pictures with their data.
				if (local && previous && isRecord(raw) && jsonEqual({ ...previous, s: raw.s }, raw)) {
					if (local.valueMetadata !== undefined) cell.valueMetadata = local.valueMetadata;
					if (local.cellMetadata !== undefined) cell.cellMetadata = local.cellMetadata;
					if (local.inCellPicture) cell.inCellPicture = local.inCellPicture;
					else if (local.valueMetadata !== undefined) delete cell.inCellPicture;
				} else if (
					local?.cellMetadata !== undefined &&
					local.formula !== undefined &&
					cell.formula === local.formula &&
					local.dynamicArray === cell.dynamicArray &&
					local.legacyFormula === cell.legacyFormula &&
					jsonEqual(local.arrayRange, cell.arrayRange)
				) {
					// A recalculation changes a cached result, not the formula's metadata.
					cell.cellMetadata = local.cellMetadata;
				}
				putCell(sheet, at.row, at.col, cell);
			} else if (local && !isSpilledCell(local)) deleteCell(sheet, at.row, at.col);
			else return;
			touched.push({ sheet: index, row: at.row, col: at.col });
			ranges.push({ start: at, end: { ...at } });
			sheetsTouched.add(index);
		};
		if (full) {
			const stale: string[] = [];
			forEachCell(sheet, (cell, row, col) => {
				const address = formatAddress({ row, col });
				if (!isSpilledCell(cell) && !cells.has(address)) stale.push(address);
			});
			for (const address of [...cells.keys(), ...stale]) put(address);
		} else for (const address of part.cells) put(address);
	}
	let namesChanged = false;
	if (completeList && (dirty.all || dirty.list || dirty.names)) {
		const names = readNames(shared.names, (key) => indexOf.get(key));
		namesChanged = !jsonEqual(names, workbook.definedNames);
		if (namesChanged) workbook.definedNames = names;
	}
	const bookChanged =
		(dirty.all || dirty.book) &&
		sharesSettings(shared) &&
		applyBook(shared.book, workbook, (field) => refuse?.({ part: 'book', field }));
	if (!structural && !sheetsTouched.size && !namesChanged && !bookChanged) return undefined;
	const change: ExternalChange = { label, structural, cells: touched };
	const [only] = sheetsTouched;
	if (sheetsTouched.size === 1 && only !== undefined) change.sheet = only;
	if (!structural && ranges.length && ranges.length <= 1024) change.ranges = ranges;
	return change;
}

/** Rebuilds the sheet list from the shared entries, keeping known sheet objects. */
function applyList(workbook: Workbook, keys: SheetKeys, entries: SheetEntry[]): boolean {
	if (!entries.length) return false; // A workbook keeps at least one sheet.
	const byKey = new Map<string, Worksheet>();
	for (const sheet of workbook.sheets) {
		const key = keys.find(sheet, entries);
		if (key !== undefined && !byKey.has(key)) byKey.set(key, sheet);
	}
	const active = workbook.sheets[workbook.activeSheet];
	keys.keepOnly(new Set(entries.map((entry) => entry.key)));
	let changed = entries.length !== workbook.sheets.length;
	const next = entries.map((entry, index) => {
		const known = byKey.get(entry.key);
		if (known && known.sheetId !== entry.sheetId)
			moveAddedSheetBinding(workbook, known, entry.sheetId);
		const sheet =
			known ?? keys.restore(entry, workbook) ?? createWorksheet(entry.name, entry.sheetId);
		keys.remember(sheet, entry.key);
		if (
			workbook.sheets[index] !== sheet ||
			sheet.name !== entry.name ||
			sheet.state !== entry.state ||
			sheet.sheetId !== entry.sheetId
		)
			changed = true;
		sheet.name = entry.name;
		sheet.sheetId = entry.sheetId;
		sheet.state = entry.state;
		if (entry.tabColor) sheet.tabColor = entry.tabColor;
		else delete sheet.tabColor;
		if (entry.defaultRowHeight !== undefined) sheet.defaultRowHeight = entry.defaultRowHeight;
		if (entry.defaultColWidth !== undefined) sheet.defaultColWidth = entry.defaultColWidth;
		else delete sheet.defaultColWidth;
		if (entry.threadedCommentsXml !== undefined)
			sheet.threadedCommentsXml = entry.threadedCommentsXml;
		else delete sheet.threadedCommentsXml;
		return sheet;
	});
	workbook.sheets.splice(0, workbook.sheets.length, ...next);
	const kept = active ? next.indexOf(active) : -1;
	workbook.activeSheet = kept >= 0 ? kept : Math.min(workbook.activeSheet, next.length - 1);
	return changed;
}
