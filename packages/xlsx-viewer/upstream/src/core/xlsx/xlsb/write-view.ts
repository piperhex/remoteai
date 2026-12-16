import { deepEqual } from '../../opc/model-equality';
import type { SheetView, Workbook, Worksheet } from '../model';
import { clampZoom, viewKeyOf } from '../view-zoom';
import { RT } from './ids';
import { readRecords, type XlsbRecord } from './records';
import { writeColor } from './write-colors';
import { view } from './write-style-pool';

export function refuseSettings(): never {
	throw new Error('This workbook setting cannot be preserved in an Excel Binary Workbook copy.');
}

/** Restore just the settings handled by the BIFF writer for the remaining model
 * comparison. Keep absence distinct from an explicit default. */
export function withoutEdits<T extends object>(old: T, next: T, keys: readonly (keyof T)[]): T {
	const result = { ...next };
	for (const key of keys) {
		if (Object.hasOwn(old, key)) result[key] = old[key];
		else delete result[key];
	}
	return result;
}

export function comparableSheet(old: Worksheet, next: Worksheet): Worksheet {
	const sheet = withoutEdits(old, next, ['tabColor', 'state']);
	sheet.view = withoutEdits(old.view, next.view, [
		'mode',
		'showFormulas',
		'showGridLines',
		'showHeaders',
		'showZeros',
		'rightToLeft',
		'zoom',
		'otherZooms',
		'selection',
		'topLeft',
		'freeze',
		'split',
	]);
	return sheet;
}

const modes = ['normal', 'pageBreakPreview', 'pageLayout'] as const;

/** [MS-XLSB] 2.4.307 BrtBeginWsView. Leave inactive zoom defaults, pane
 * positions, selections and the other window views alone. */
function display(data: DataView, old: SheetView, next: SheetView): void {
	const flags =
		(next.showFormulas ? 2 : 0) |
		(next.showGridLines ? 4 : 0) |
		(next.showHeaders ? 8 : 0) |
		(next.showZeros ? 16 : 0) |
		(next.rightToLeft ? 32 : 0);
	data.setUint16(0, (data.getUint16(0, true) & ~62) | flags, true);
	const mode = modes.indexOf(viewKeyOf(next.mode));
	if (mode < 0 || (next.mode === 'pageLayout' && (next.freeze || next.split))) refuseSettings();
	if (old.mode !== next.mode) data.setUint32(2, mode, true);
	if (old.zoom !== next.zoom || old.mode !== next.mode) {
		if (clampZoom(next.zoom) !== next.zoom) refuseSettings();
		data.setUint16(18, next.zoom, true);
	}
	for (const [index, key] of modes.entries()) {
		const value = key === viewKeyOf(next.mode) ? next.zoom : next.otherZooms?.[key];
		const prior = key === viewKeyOf(old.mode) ? old.zoom : old.otherZooms?.[key];
		if (prior === value) continue;
		if (value !== undefined && clampZoom(value) !== value) refuseSettings();
		data.setUint16(20 + index * 2, value ?? 0, true);
	}
}

/** [MS-XLSB] 2.4.318 BrtCalcProp. Preserve automatic-except-tables and
 * unmodelled options when the corresponding setting was not changed. */
export function calculation(
	records: readonly XlsbRecord[],
	base: Workbook,
	book: Workbook,
	stale: boolean,
): boolean {
	const mode = base.calcMode !== book.calcMode;
	const ref = base.refMode !== book.refMode;
	const iterate = !deepEqual(base.iterate, book.iterate);
	const full = !!book.fullCalcOnLoad && !base.fullCalcOnLoad;
	if (!mode && !ref && !iterate && !full && !stale) return false;
	const props = records.filter(({ type }) => type === RT.calcProp);
	if (!props.length && !mode && !ref && !iterate && !full) return false;
	if (props.length !== 1 || props[0]!.data.length !== 26) refuseSettings();
	const data = view(props[0]!.data);
	let flags = data.getUint16(24, true);
	if (mode) data.setUint32(4, book.calcMode === 'manual' ? 0 : 1, true);
	if (ref) flags = book.refMode === 'R1C1' ? flags & ~2 : flags | 2;
	if (iterate) {
		flags = book.iterate ? flags | 4 : flags & ~4;
		if (book.iterate) {
			const { count, delta } = book.iterate;
			if (
				!Number.isInteger(count) ||
				count < 1 ||
				count > 32767 ||
				!Number.isFinite(delta) ||
				delta < 0
			)
				refuseSettings();
			data.setUint32(8, count, true);
			data.setFloat64(12, delta, true);
		}
	}
	if (stale || iterate || mode || full) flags |= 1;
	data.setUint16(24, flags, true);
	return true;
}

export interface TabEdit {
	before: Worksheet;
	after: Worksheet;
	/** Changed selection by workbook window index. */
	selected: Map<number, boolean>;
}

export function patchTab(
	bytes: Uint8Array,
	part: string,
	max: number,
	chart: boolean,
	edit: TabEdit,
): void {
	const { before, after, selected } = edit;
	const color = !deepEqual(before.tabColor, after.tabColor);
	const changedView = !deepEqual(before.view, after.view);
	if (chart && changedView) refuseSettings();
	const seen = new Set<number>();
	let properties = false;
	for (const { type, data } of readRecords(bytes, part, max)) {
		if (color && type === (chart ? RT.csProp : RT.wsProp)) {
			if (properties || data.length < (chart ? 10 : 11)) refuseSettings();
			writeColor(view(data), chart ? 2 : 3, after.tabColor);
			properties = true;
		}
		if (type !== (chart ? RT.csView : RT.wsView)) continue;
		if (data.length !== (chart ? 10 : 30)) refuseSettings();
		const record = view(data);
		const id = record.getUint32(chart ? 6 : 26, true);
		if (seen.has(id)) refuseSettings();
		seen.add(id);
		if (changedView && !id) display(record, before.view, after.view);
		if (selected.has(id) || after.state !== 'visible') {
			const bit = chart ? 1 : 64;
			const flags = record.getUint16(0, true);
			record.setUint16(0, selected.get(id) ? flags | bit : flags & ~bit, true);
		}
	}
	if ((color && !properties) || (changedView && !seen.has(0))) refuseSettings();
	for (const [id, active] of selected) if (active && !seen.has(id)) refuseSettings();
}
