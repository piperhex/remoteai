// Model to shared document: writes only what differs, so a local edit becomes a minimal
// transaction and concurrent edits to other cells, rows or sheets are left alone. Call inside
// `doc.transact`.
import type * as Y from 'yjs';
import type { LeftOutValue } from '../../collab/refusal';
import {
	type CellRange,
	formatAddress,
	normalizeRange,
	parseAddress,
	rangeContains,
} from '../address';
import { forEachCell, forEachCellInRange, getCell } from '../cells';
import type { Workbook, Worksheet } from '../model';
import { PictureBridge } from './cell-pictures';
import { encodeCell } from './codec';
import { cacheAddress, cacheKey, readSharedCell, writeSettledCell } from './cached-cell';
import { writeLines } from './lines';
import { writeNames } from './names';
import {
	LIST_PARTS,
	SCHEMA_VERSION,
	type SharedWorkbook,
	childMap,
	jsonEqual,
	newSheetMap,
	setIfChanged,
	sheetPart,
} from './schema';
import { type SheetEntry, type SheetKeys, reorder, sheetEntries } from './sheets';
import { PrefixStore } from './keyed';
import { type PartHost, writeSheetParts } from './sheet-parts';
import type { PictureMedia } from './picture-spec';
import { writeSettings } from './settings';
import { writeBook } from './book';
import { StyleBridge, sharedStyleKey } from './styles';

/** Item identity and key minting of one sheet's keyed parts; `refuse` hears values left out. */
export const partHost = (
	shared: SharedWorkbook,
	keys: SheetKeys,
	sheetKey: string,
	media: PictureMedia,
	refuse?: (value: LeftOutValue) => void,
): PartHost => ({
	store: (part) => new PrefixStore(shared.parts[part], sheetKey),
	ids: (part) => keys.ids(sheetKey, part),
	mint: () => keys.mint(),
	media,
	...(refuse && { refuse: (part, field) => refuse({ part, field }) }),
});

/** What a write covers: the whole workbook, or one sheet (optionally only some cell ranges). */
export type WriteScope = { kind: 'all' } | { kind: 'sheet'; sheet: number; ranges?: CellRange[] };

export function writeDeferredCalculation(
	shared: SharedWorkbook,
	keys: SheetKeys,
	workbook: Workbook,
): void {
	const entries = sheetEntries(shared.sheets);
	const styles = new StyleBridge(
		workbook,
		shared.styles,
		String(shared.meta.get('defaultStyle') ?? ''),
		false,
	);
	const pictures = new PictureBridge(workbook, shared.media, false);
	for (const sheet of workbook.sheets) {
		const key = keys.find(sheet, entries);
		const map = key === undefined ? undefined : childMap(shared.sheets, key);
		const cells = map && childMap(map, 'cells');
		if (!cells) continue;
		forEachCell(sheet, (cell, row, col) => {
			const entry = encodeCell(cell, styles.keyOf, pictures.refOf);
			if (entry) writeSettledCell(cells, formatAddress({ row, col }), entry);
		});
	}
}

/** Positions a range covers are probed one by one up to this size; larger ranges scan. */
const PROBE_LIMIT = 4096;

export function writeWorkbook(
	shared: SharedWorkbook,
	keys: SheetKeys,
	workbook: Workbook,
	scope: WriteScope,
): void {
	const { meta, sheets } = shared;
	setIfChanged(meta, 'v', SCHEMA_VERSION);
	// Stamps rooms whose peers share the object-list parts; older rooms are left alone on read.
	setIfChanged(meta, 'parts', 1);
	// And ink, which a build before it kept local: its peers' rooms leave a joiner's ink alone.
	setIfChanged(meta, 'ink', 1);
	// PivotTables joined the lists later: their own stamp keeps older rooms' PivotTables local.
	setIfChanged(meta, 'pivots', 1);
	// Sheet and workbook settings and floating pictures, which a build before them kept local.
	setIfChanged(meta, 'settings', 1);
	writeBook(shared.book, workbook);
	let defaultKey = meta.get('defaultStyle');
	if (typeof defaultKey !== 'string') {
		const base = workbook.styles[0];
		defaultKey = base ? sharedStyleKey(base) : '';
		meta.set('defaultStyle', defaultKey);
	}
	const styles = new StyleBridge(workbook, shared.styles, defaultKey as string, true);
	styles.keyOf(0);
	const pictures = new PictureBridge(workbook, shared.media, true);
	const entries = sheetEntries(sheets);
	const known = workbook.sheets.map((sheet) => keys.find(sheet, entries));
	const full = scope.kind === 'all' || known.some((key) => key === undefined || !sheets.has(key));
	if (full) setIfChanged(meta, 'date1904', workbook.date1904);
	const keyList = workbook.sheets.map((sheet) => keys.resolve(sheet, entries, sheets, full));

	if (full) {
		const live = new Set(keyList);
		keys.keepOnly(live);
		for (const key of [...sheets.keys()]) if (!live.has(key)) sheets.delete(key);
		for (const part of LIST_PARTS)
			for (const key of [...shared.parts[part].keys()])
				if (!live.has(key.slice(0, key.indexOf('/')))) shared.parts[part].delete(key);
	}
	workbook.sheets.forEach((sheet, index) => {
		const key = keyList[index];
		if (key === undefined) return;
		let map = childMap(sheets, key);
		const created = !map;
		if (!map) {
			map = newSheetMap();
			sheets.set(key, map);
		}
		if (!full && !created && scope.kind === 'sheet' && scope.sheet !== index) {
			writeProps(map, sheet);
			return;
		}
		writeProps(map, sheet);
		writeLines(
			sheet,
			{
				rows: sheetPart(map, 'rows'),
				cols: sheetPart(map, 'cols'),
				merges: sheetPart(map, 'merges'),
			},
			styles.keyOf,
		);
		const ranges = !full && scope.kind === 'sheet' ? scope.ranges : undefined;
		writeCells(sheet, sheetPart(map, 'cells'), styles.keyOf, pictures.refOf, ranges);
		// A cell-range edit (typing, paste, format) cannot change drawings: skip charts and ink.
		writeSheetParts(sheet, partHost(shared, keys, key, pictures), {
			charts: ranges === undefined,
		});
	});
	writeOrder(sheets, keyList, entries);
	writeNames(shared.names, workbook.definedNames, (index) => keyList[index]);
}

function writeProps(map: Y.Map<unknown>, sheet: Worksheet): void {
	const props = sheetPart(map, 'props');
	setIfChanged(props, 'name', sheet.name);
	setIfChanged(props, 'sheetId', sheet.sheetId);
	setIfChanged(props, 'state', sheet.state);
	setIfChanged(props, 'tab', sheet.tabColor ? structuredClone(sheet.tabColor) : undefined);
	setIfChanged(props, 'rh', sheet.defaultRowHeight);
	setIfChanged(props, 'cw', sheet.defaultColWidth);
	setIfChanged(props, 'threadedCommentsXml', sheet.threadedCommentsXml);
	writeSettings(props, sheet);
}

function writeOrder(sheets: Y.Map<unknown>, keyList: string[], entries: SheetEntry[]): void {
	const orders = new Map(entries.map((entry) => [entry.key, entry.order]));
	const current = keyList.map((key) => {
		const props = childMap(sheets, key);
		return props && childMap(props, 'props')?.has('order') ? orders.get(key) : undefined;
	});
	for (const [index, order] of reorder(current)) {
		const key = keyList[index];
		const props = key === undefined ? undefined : childMap(sheets, key);
		if (props) sheetPart(props, 'props').set('order', order);
	}
}

function writeCells(
	sheet: Worksheet,
	cells: Y.Map<unknown>,
	keyOf: (styleId: number | undefined) => string | undefined,
	refOf: PictureBridge['refOf'],
	ranges?: CellRange[],
): void {
	const write = (row: number, col: number): string => {
		const key = formatAddress({ row, col });
		const cell = getCell(sheet, row, col);
		const value = cell && encodeCell(cell, keyOf, refOf);
		if (!jsonEqual(value, readSharedCell(cells, key))) {
			setIfChanged(cells, key, value);
			cells.delete(cacheKey(key));
		}
		return key;
	};
	if (!ranges) {
		const live = new Set<string>();
		forEachCell(sheet, (_cell, row, col) => live.add(write(row, col)));
		for (const key of [...cells.keys()]) if (!live.has(cacheAddress(key) ?? key)) cells.delete(key);
		return;
	}
	for (const raw of ranges) {
		const range = normalizeRange(raw);
		const area = (range.end.row - range.start.row + 1) * (range.end.col - range.start.col + 1);
		if (area <= PROBE_LIMIT) {
			for (let row = range.start.row; row <= range.end.row; row++)
				for (let col = range.start.col; col <= range.end.col; col++) write(row, col);
			continue;
		}
		const live = new Set<string>();
		forEachCellInRange(sheet, range, (_cell, row, col) => live.add(write(row, col)));
		for (const key of [...cells.keys()]) {
			const at = parseAddress(key);
			if (!live.has(key) && at && rangeContains(range, at)) {
				cells.delete(key);
				cells.delete(cacheKey(key));
			}
		}
	}
}
