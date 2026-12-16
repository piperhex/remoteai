import type { CellRange } from '../../xlsx/address';
import { calcFormat, calcFormatMembers } from './calc-format';
import { unoConstants } from './uno-font';
import { calcData, calcInput, calcNumber, calcString } from './calc-data';
import {
	calcNavigation,
	cellAddressMembers,
	rangeAddressMembers,
	usedAreaMembers,
	moveUsedArea,
} from './calc-navigation';
import { namedArea } from './excel-names';
import { ExcelArea, RangeReferences, worksheetArea } from './excel-range';
import { excelInput } from './excel-values';
import { VbaHostError } from './host-objects';
import {
	officeGetters,
	officeIndex,
	officeNumeric,
	officeText,
	type VbaOfficeHost,
} from './office';
import { excelVbaHost, type VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

import {
	unoRead as read,
	unoCall as call,
	unoProperty as property,
	unoString as text,
	unoIndexMembers,
	unoIndexAccess,
	unoServiceMembers,
	unoServices,
	unoNameMembers,
	unoNames,
} from './uno-members';
const cellAccess = [
	read('getCellByPosition', 'Column', 'Row'),
	read('getCellRangeByPosition', 'Left', 'Top', 'Right', 'Bottom'),
];
const rangeMembers = [
	...cellAccess,
	...rangeAddressMembers,
	...property('DataArray'),
	...calcFormatMembers,
];
/** Calc's VBA-compatible spreadsheet subset, scoped to the supplied workbook.
 * No service manager, desktop, external documents or add-in caller is exposed. */
export function calcVbaHost(input: Parameters<typeof excelVbaHost>[0]): VbaOfficeHost {
	return (objects) => {
		if (input.isAddin?.()) throw new VbaHostError(91);
		const office = excelVbaHost(input)(objects);
		const refs = new RangeReferences(objects, (sheet, name) => namedArea(input, sheet, name));
		const nav = calcNavigation(objects, refs, input);
		objects.defineClass({
			name: 'CalcDocument',
			members: [
				...unoServiceMembers,
				read('Sheets'),
				read('getSheets'),
				read('CurrentController'),
				read('getCurrentController'),
				read('CurrentSelection'),
				read('getCurrentSelection'),
			],
		});
		objects.defineClass({
			name: 'CalcController',
			members: [
				{ ...read('ActiveSheet'), set: true },
				read('getActiveSheet'),
				call('setActiveSheet', 'xActiveSheet'),
				read('Selection'),
				read('getSelection'),
				read('select', 'xSelection'),
			],
		});
		objects.defineClass({
			name: 'CalcSheets',
			members: [
				...unoIndexMembers,
				...unoNameMembers,
				read('getByName', 'Name'),
				read('hasByName', 'Name'),
			],
		});
		objects.defineClass({
			name: 'CalcSheet',
			members: [
				read('Name'),
				read('getName'),
				read('createCursor'),
				read('createCursorByRange', 'aRange'),
				read('getCellRangeByName', 'RangeName'),
				...cellAccess,
			],
		});
		objects.defineClass({ name: 'CalcRange', members: rangeMembers });
		objects.defineClass({ name: 'CalcCursor', members: [...rangeMembers, ...usedAreaMembers] });
		objects.defineClass({
			name: 'CalcCell',
			members: [
				...rangeMembers,
				...cellAddressMembers,
				...property('Value'),
				...property('String'),
			],
		});

		const access = (sheet: VbaWorksheetPort, current: () => CellRange) => {
			const position = (column?: VbaWireValue, row?: VbaWireValue) => {
				const area = current();
				const col = area.start.col + officeIndex(column);
				const r = area.start.row + officeIndex(row);
				if (col < area.start.col || col > area.end.col || r < area.start.row || r > area.end.row)
					throw new VbaHostError(9);
				return { row: r, col };
			};
			return {
				getCellByPosition: ([col, row]: readonly VbaWireValue[]) => {
					const cell = position(col, row);
					return range(sheet, { start: cell, end: cell });
				},
				getCellRangeByPosition: ([left, top, right, bottom]: readonly VbaWireValue[]) =>
					range(sheet, { start: position(left, top), end: position(right, bottom) }),
			};
		};
		function range(sheet: VbaWorksheetPort, area: CellRange, cursor = false): VbaWireObject {
			const bounds = new ExcelArea(area);
			const format = calcFormat(sheet, () => {
				nav.sheetIndex(sheet);
				return area;
			});
			const { row, col } = area.start;
			const write = (member: string, value?: VbaWireValue, propertyOnly = false) => {
				if (input.readOnly() || input.isAddin?.()) throw new VbaHostError(1004);
				if (!value) throw new VbaHostError(449);
				if (propertyOnly || !['DataArray', 'Value', 'String'].includes(member))
					return format.set(member, value);
				nav.sheetIndex(sheet);
				if (member === 'DataArray') return sheet.write(area, calcInput(value, area));
				if (member === 'Value') return sheet.write(area, [[officeNumeric(value)]]);
				const string = text(value);
				sheet.write(area, [[string === '' ? null : excelInput(value)]]);
			};
			const value = () => calcNumber(sheet.read(row, col));
			const string = () => officeText(sheet.text?.(row, col) ?? calcString(sheet.read(row, col)));
			const data = () => calcData(sheet, area);
			const address = () => nav.address(sheet, area, false);
			const cell = () => nav.address(sheet, area, true);
			const handle = objects.add(
				cursor ? 'CalcCursor' : bounds.count === 1 ? 'CalcCell' : 'CalcRange',
				{
					get: officeGetters({
						...access(sheet, () => area),
						...format.getters,
						RangeAddress: address,
						getRangeAddress: address,
						CellAddress: cell,
						getCellAddress: cell,
						Value: value,
						getValue: value,
						String: string,
						getString: string,
						DataArray: data,
						getDataArray: data,
					}),
					let: (member, _args, next) => write(member, next),
					call: (member, [next, propertyValue]) => {
						if (cursor && member.startsWith('goto')) {
							nav.sheetIndex(sheet);
							area = moveUsedArea(sheet, area, member, next);
							refs.remember(objects.objectKey(handle.id!)!, sheet, [area]);
						} else if (member === 'setPropertyValue') write(text(next), propertyValue, true);
						else write(member.slice(3), next);
						return undefined;
					},
				},
			);
			refs.remember(objects.objectKey(handle.id!)!, sheet, [area]);
			return handle;
		}
		const wrap = (sheet?: VbaWorksheetPort) => {
			if (!sheet) throw new VbaHostError(9);
			const name = () => officeText(sheet.name);
			const all = () => worksheetArea('cell', undefined);
			const handle = objects.add('CalcSheet', {
				get: officeGetters({
					...access(sheet, all),
					createCursor: () => range(sheet, all(), true),
					createCursorByRange: ([arg]) => range(sheet, nav.cursorArea(sheet, arg), true),
					Name: name,
					getName: name,
					getCellRangeByName: ([arg]) => {
						if (text(arg).length > 255) throw new VbaHostError(1004);
						return range(sheet, refs.resolve(sheet, arg, undefined));
					},
				}),
			});
			return nav.rememberSheet(handle, sheet);
		};

		const byName = (arg?: VbaWireValue) => {
			const name = text(arg).toLowerCase();
			return input.sheets().find((sheet) => sheet.name.toLowerCase() === name);
		};
		const sheets = objects.add('CalcSheets', {
			get: officeGetters({
				...unoIndexAccess(input.sheets, wrap),
				...unoNames(input.sheets),
				getByName: ([name]) => wrap(byName(name)),
				hasByName: ([name]) => ({ t: 'boolean', v: !!byName(name) }),
			}),
		});
		const active = () => wrap(input.sheets()[input.activeSheet()]);
		const selection = () => {
			const sheet = input.sheets()[input.activeSheet()];
			const selected = input.selection?.(false);
			if (!selected || !sheet) throw new VbaHostError(438);
			if ('start' in selected) return range(sheet, selected);
			if (selected.length !== 1) throw new VbaHostError(438);
			return range(sheet, selected[0]!);
		};
		const controller = objects.add('CalcController', {
			set: (_member, _args, value) => nav.activate(value),
			call: (_member, [value]) => {
				nav.activate(value);
				return undefined;
			},
			get: officeGetters({
				ActiveSheet: active,
				getActiveSheet: active,
				select: nav.select,
				Selection: selection,
				getSelection: selection,
			}),
		});
		const document = objects.add('CalcDocument', {
			get: officeGetters({
				...unoServices('com.sun.star.sheet.SpreadsheetDocument'),
				Sheets: () => sheets,
				getSheets: () => sheets,
				CurrentController: () => controller,
				getCurrentController: () => controller,
				CurrentSelection: selection,
				getCurrentSelection: selection,
			}),
		});
		return {
			...office,
			globals: [
				...office.globals,
				{ name: 'ThisComponent', object: document },
				{ name: 'com', object: unoConstants(objects) },
			],
		};
	};
}
