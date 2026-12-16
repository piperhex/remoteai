import { normalizeRange, type CellRange } from '../../xlsx/address';
import { excelFlag } from './excel-groups';
import { ExcelArea, type RangeReferences } from './excel-range';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeLong } from './office';
import type { excelVbaHost, VbaWorksheetPort } from './office-excel';
import { unoCall, unoRead } from './uno-members';
import type { VbaWireObject, VbaWireValue } from './wire';

export const rangeAddressMembers = [unoRead('RangeAddress'), unoRead('getRangeAddress')];
export const cellAddressMembers = [unoRead('CellAddress'), unoRead('getCellAddress')];
export const usedAreaMembers = [
	unoCall('gotoStartOfUsedArea', 'bExpand'),
	unoCall('gotoEndOfUsedArea', 'bExpand'),
];

const sameSheet = (a: VbaWorksheetPort, b: VbaWorksheetPort) =>
	a.identity || b.identity ? a.identity === b.identity : a === b || a.name === b.name;

export function calcNavigation(
	objects: VbaHostObjects,
	refs: RangeReferences,
	input: Parameters<typeof excelVbaHost>[0],
) {
	objects.defineClass({
		name: 'CalcCellAddress',
		members: ['Sheet', 'Row', 'Column'].map((name) => unoRead(name)),
	});
	objects.defineClass({
		name: 'CalcRangeAddress',
		members: ['Sheet', 'StartRow', 'StartColumn', 'EndRow', 'EndColumn'].map((name) =>
			unoRead(name),
		),
	});
	const sheetIndex = (sheet: VbaWorksheetPort) => {
		const index = input.sheets().findIndex((s) => sameSheet(s, sheet));
		if (index < 0) throw new VbaHostError(5825);
		return index;
	};
	const address = (sheet: VbaWorksheetPort, { start, end }: CellRange, cell: boolean) => {
		const index = sheetIndex(sheet);
		return objects.add(cell ? 'CalcCellAddress' : 'CalcRangeAddress', {
			get: officeGetters({
				Sheet: () => officeLong(index),
				Row: () => officeLong(start.row),
				Column: () => officeLong(start.col),
				StartRow: () => officeLong(start.row),
				StartColumn: () => officeLong(start.col),
				EndRow: () => officeLong(end.row),
				EndColumn: () => officeLong(end.col),
			}),
		});
	};
	const sheets = new WeakMap<object, VbaWorksheetPort>();
	const activate = (arg?: VbaWireValue) => {
		const key = arg?.t === 'object' && arg.id && objects.objectKey(arg.id);
		const sheet = key && sheets.get(key);
		if (!sheet) throw new VbaHostError(13);
		const target = input.sheets()[sheetIndex(sheet)];
		if (!target?.activate) throw new VbaHostError(438);
		if (target.state && target.state !== 'visible') throw new VbaHostError(1004);
		target.activate();
	};
	return {
		address,
		activate,
		sheetIndex,
		rememberSheet: (handle: VbaWireObject, sheet: VbaWorksheetPort) => {
			sheets.set(objects.objectKey(handle.id!)!, sheet);
			return handle;
		},
		select: ([arg]: readonly VbaWireValue[]): VbaWireValue => {
			const { sheet, areas } = refs.reference(arg);
			if (sheetIndex(sheet) !== input.activeSheet() || areas.length !== 1)
				throw new VbaHostError(1004);
			if (!sheet.select) throw new VbaHostError(438);
			sheet.select(areas[0]!, false);
			return { t: 'boolean', v: true };
		},
		cursorArea: (sheet: VbaWorksheetPort, arg?: VbaWireValue) => {
			const ref = refs.reference(arg);
			if (!sameSheet(ref.sheet, sheet) || ref.areas.length !== 1) throw new VbaHostError(1004);
			return ref.areas[0]!;
		},
	};
}

/** Keep a cursor as a rectangle. Even a whole-sheet cursor needs no grid scan. */
export function moveUsedArea(
	sheet: VbaWorksheetPort,
	area: CellRange,
	member: string,
	expand?: VbaWireValue,
): CellRange {
	if (!sheet.usedRange) throw new VbaHostError(438);
	const used = sheet.usedRange();
	const point = used
		? new ExcelArea(used).area[member === 'gotoEndOfUsedArea' ? 'end' : 'start']
		: { row: 0, col: 0 };
	if (!excelFlag(expand)) return { start: point, end: point };
	// Calc keeps the opposite corner fixed. A fresh whole-sheet cursor can shrink.
	const anchor = member === 'gotoEndOfUsedArea' ? area.start : area.end;
	return normalizeRange({ start: anchor, end: point });
}
