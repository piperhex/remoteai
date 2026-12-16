import { deepEqual } from '../../opc/model-equality';
import { MAX_COL, MAX_ROW, normalizeRange, rangeContains, type CellAddress } from '../address';
import { splitActivePane } from '../layout/split';
import type { SheetView } from '../model';
import { RT } from './ids';
import type { XlsbRecord } from './records';
import { PANE_NAMES } from './sheet-props';
import type { CellRecordChanges } from './write-offsets';
import { binaryRecord, recordBytes, recordStart } from './write-record';
import { view } from './write-style-pool';
import { refuseSettings } from './write-view';

type Selection = NonNullable<SheetView['selection']>;
export interface PaneEdit {
	before: SheetView;
	after: SheetView;
}

export function panesChanged(before: SheetView, after: SheetView): boolean {
	return (
		!deepEqual(before.selection, after.selection) ||
		!deepEqual(before.topLeft, after.topLeft) ||
		!deepEqual(before.split, after.split) ||
		!deepEqual(before.freeze, after.freeze)
	);
}

function bounded(n: number, max: number): number {
	if (!Number.isInteger(n) || n < 0 || n > max) refuseSettings();
	return n;
}

function address(data: DataView, offset: number, cell: CellAddress): void {
	data.setUint32(offset, bounded(cell.row, MAX_ROW), true);
	data.setUint32(offset + 4, bounded(cell.col, MAX_COL), true);
}

/** BrtSel.dwRfxAct indexes the range containing the active cell, even if
 * that range was selected last. BIFF uses row pairs followed by column pairs. */
function selection(pane: number, { active, ranges }: Selection): Uint8Array {
	if (!ranges.length) ranges = [{ start: active, end: active }];
	if (ranges.length > 32767) refuseSettings();
	const { bytes, data } = binaryRecord(RT.sel, 20 + ranges.length * 16);
	data.setUint32(0, pane, true);
	address(data, 4, active);
	data.setUint32(16, ranges.length, true);
	let selected = -1;
	for (const [i, range] of ranges.entries()) {
		const normalized = normalizeRange(range);
		if (selected < 0 && rangeContains(normalized, active)) selected = i;
		const { start, end } = normalized;
		const at = 20 + i * 16;
		data.setUint32(at, bounded(start.row, MAX_ROW), true);
		data.setUint32(at + 4, bounded(end.row, MAX_ROW), true);
		data.setUint32(at + 8, bounded(start.col, MAX_COL), true);
		data.setUint32(at + 12, bounded(end.col, MAX_COL), true);
	}
	if (selected < 0) refuseSettings();
	data.setUint32(12, selected, true);
	return bytes;
}

/** BrtPane uses the same axis order as readPane. Keep the original frozen
 * vs frozen-and-split flags when the user merely moves the active cell. */
function paneRecords(
	header: DataView,
	previous: readonly XlsbRecord[],
	{ before, after }: PaneEdit,
): Uint8Array[] {
	const chunks: Uint8Array[] = [];
	const { freeze, split, topLeft } = after;
	const first = split ? split.topLeft : freeze ? undefined : topLeft;
	const old = previous[0]?.type === RT.pane ? previous[0].data : undefined;
	const keep =
		!!old &&
		deepEqual(before.freeze, freeze) &&
		deepEqual(before.split, split) &&
		deepEqual(before.topLeft, topLeft);
	if (!keep) address(header, 6, first ?? { row: 0, col: 0 });
	let active = 3;
	if (keep && old) {
		if (old.length !== 29) refuseSettings();
		active = bounded(view(old).getUint32(24, true), 3);
		const { bytes, data } = binaryRecord(RT.pane, old.length);
		bytes.set(old, data.byteOffset);
		chunks.push(bytes);
	} else if (freeze || split) {
		if (freeze && split) refuseSettings();
		const x = bounded(freeze?.cols ?? split!.x, freeze ? MAX_COL : 0x7fffffff);
		const y = bounded(freeze?.rows ?? split!.y, freeze ? MAX_ROW : 0x7fffffff);
		if (!x && !y) refuseSettings();
		active = PANE_NAMES.indexOf(splitActivePane(split ?? { x, y }));
		const { data, bytes } = binaryRecord(RT.pane, 29);
		data.setFloat64(0, x, true);
		data.setFloat64(8, y, true);
		address(data, 16, {
			row: Math.max(topLeft?.row ?? 0, freeze?.rows ?? 0),
			col: Math.max(topLeft?.col ?? 0, freeze?.cols ?? 0),
		});
		data.setUint32(24, active, true);
		// fFrozen | fFrozenNoSplit, as Excel saves a freeze.
		data.setUint8(28, freeze ? 3 : 0);
		chunks.push(bytes);
	}
	const selections = new Map<number, Uint8Array>();
	if (keep && freeze) {
		for (const record of previous.slice(1)) {
			const pane = bounded(view(record.data).getUint32(0, true), 3);
			if (pane === active) continue;
			const { data, bytes } = binaryRecord(RT.sel, record.data.length);
			bytes.set(record.data, data.byteOffset);
			selections.set(pane, bytes);
		}
	}
	for (const [index, name] of PANE_NAMES.entries()) {
		const own = index === active ? after.selection : split?.paneSelections?.[name];
		if (own) selections.set(index, selection(index, own));
	}
	if (selections.size && !selections.has(active)) {
		const origin = { row: 0, col: 0 };
		selections.set(active, selection(active, { active: origin, ranges: [] }));
	}
	for (const index of [3, 1, 2, 0]) {
		const record = selections.get(index);
		if (record) chunks.push(record);
	}
	return chunks;
}

/** Replace the main window's pane/selection records without consuming other
 * window views or future records following the selection list. */
export function patchPanes(
	input: readonly XlsbRecord[],
	bytes: Uint8Array,
	edits: CellRecordChanges,
	change: PaneEdit,
): number {
	const begin = input.findIndex(
		({ type, data }) => type === RT.wsView && data.length === 30 && !view(data).getUint32(26, true),
	);
	if (begin < 0) refuseSettings();
	let end = begin + 1;
	if (input[end]?.type === RT.pane) end++;
	const panes = new Set<number>();
	while (input[end]?.type === RT.sel) {
		const { data } = input[end++]!;
		if (data.length < 20 || data.length !== 20 + 16 * view(data).getUint32(16, true))
			refuseSettings();
		const id = bounded(view(data).getUint32(0, true), 3);
		if (panes.has(id)) refuseSettings();
		panes.add(id);
	}
	let cursor = end;
	while (input[cursor]?.type !== RT.endWsView) {
		const type = input[cursor++]?.type;
		if (
			type === undefined ||
			type === RT.wsView ||
			type === RT.pane ||
			type === RT.sel ||
			type === RT.beginSheetData
		)
			refuseSettings();
	}
	const previous = input.slice(begin + 1, end);
	const chunks = paneRecords(view(input[begin]!.data), previous, change);
	edits.replace(
		recordStart(input, bytes, begin + 1),
		recordStart(input, bytes, end),
		recordBytes(chunks),
	);
	return chunks.length - previous.length;
}
