import type { CellAddress, CellRange } from '../../xlsx/address';
import type { RangeSearch } from '../../xlsx/edit/range-search';
import { findConstants } from './excel-find';
import { excelEvents } from './excel-events';
import { excelFunctions } from './excel-functions';
import { specialCellConstants } from './excel-special-cells';
import { combineRanges, unionAreas } from './excel-areas';
import { excelRanges, xlDirection } from './excel-range-object';
import { underlineConstants } from './excel-format';
import type { StylePatch } from '../../xlsx/styles';
import type {
	CellStyle,
	CellValue,
	ColumnInfo,
	DefinedName,
	Font,
	RowInfo,
	SheetState,
	ThemePalette,
} from '../../xlsx/model';
import { excelNames, namedArea } from './excel-names';
import { defineExcelClasses } from './excel-classes';
import { excelSheets, sheetTypes, sheetVisibility, type CarriedTab } from './excel-sheets';
import { excelFlag } from './excel-groups';
import { RangeReferences, referenceStyles } from './excel-range';
import { VbaHostError } from './host-objects';
import {
	officeCollection,
	officeGetters,
	officeIndex,
	officeItem,
	officeLong,
	officeText,
	type VbaOfficeHost,
} from './office';
import type { VbaWireObject, VbaWireValue } from './wire';

export interface VbaWorksheetPort {
	/** Stable handle when a host creates a new port on each collection access. */
	readonly identity?: object;
	readonly name: string;
	readonly codeName?: string;
	readonly index?: number;
	readonly state?: SheetState;
	readonly protected?: boolean;
	rename?(name: string): void;
	setVisible?(state: SheetState): void;
	activate?(): void;
	select?(range: CellRange, activate: boolean, areas?: readonly CellRange[]): void;
	batch?(apply: () => void): void;
	usedRange?(): CellRange | undefined;
	/** Sparse row and column layout for SpecialCells(xlCellTypeVisible). */
	visibility?(): {
		rowInfo: ReadonlyMap<number, RowInfo>;
		columns: readonly ColumnInfo[];
		hiddenByDefault?: boolean;
	};
	currentRegion?(cell: CellAddress): CellRange;
	find?(
		area: CellRange,
		query: RangeSearch,
		after: CellAddress,
		previous: boolean,
	): CellAddress | undefined;
	end?(cell: CellAddress, key: 'ctrlUp' | 'ctrlDown' | 'ctrlLeft' | 'ctrlRight'): CellAddress;
	formula?(row: number, col: number): string | undefined;
	formulaR1C1?(row: number, col: number): string | undefined;
	numberFormat?(row: number, col: number): string;
	/** The effective cell format and its workbook defaults. */
	cellStyle?(
		row: number,
		col: number,
	): { style: CellStyle; defaultFont: Font; theme: ThemePalette };
	/** Apply only the supplied fields, retaining unrelated formats and cell values. */
	applyStyle?(range: CellRange, patch: StylePatch): void;
	clearFormats?(range: CellRange): void;
	setNumberFormat?(range: CellRange, code: string): void;
	groups?(range: CellRange, kind: 'array' | 'merge'): readonly CellRange[];
	merge?(range: CellRange, mode: 'across' | 'merge' | 'unmerge'): void;
	protection?(row: number, col: number, key: 'locked' | 'hidden'): boolean;
	text?(row: number, col: number): string;
	read(row: number, col: number): CellValue;
	write(range: CellRange, values: CellValue[][]): void;
	writeFormulas?(
		range: CellRange,
		values: CellValue[][],
		options: { fill: boolean; r1c1: boolean; dynamic: boolean },
	): void;
	clearContents?(range: CellRange): void;
}

/** The open workbook, its visible sheet and bounded A1 cell values. */
export function excelVbaHost(input: {
	readonly name: () => string;
	readonly codeName?: () => string;
	readonly sheets: () => readonly VbaWorksheetPort[];
	/** Tabs without a grid, and the zero-based active index among all tabs. */
	readonly carriedTabs?: () => readonly CarriedTab[];
	readonly activeTab?: () => number;
	readonly names?: () => readonly DefinedName[];
	readonly activeSheet: () => number;
	readonly readOnly: () => boolean;
	readonly isAddin?: () => boolean;
	readonly selection?: (activeCell: boolean) => CellRange | readonly CellRange[] | undefined;
}): VbaOfficeHost {
	return (objects) => {
		defineExcelClasses(objects);
		const refs = new RangeReferences(objects, (sheet, name) => namedArea(input, sheet, name));
		const events = excelEvents(
			objects,
			input,
			() => workbook,
			(sheet) => tabs.wrap(sheet),
			(sheet, areas): VbaWireObject => multiple(sheet, areas),
		);
		const { range, multiple, sheetRanges, assign } = excelRanges(
			objects,
			refs,
			input,
			(): VbaWireObject => application,
			(sheet): VbaWireObject => tabs.wrap(sheet),
			events,
		);
		const functions = excelFunctions(objects, refs, range);
		const names = excelNames(objects, input, {
			application: () => application,
			workbook: () => workbook,
			worksheet: (sheet) => tabs.wrap(sheet),
			range: (sheet, area) => range(sheet, area),
		});
		const worksheet = (sheet: VbaWorksheetPort): VbaWireObject =>
			objects.add('Worksheet', {
				let: (member, args, value) => {
					if (input.readOnly()) throw new VbaHostError(1004);
					if (member === 'Name') {
						if (!sheet.rename) throw new VbaHostError(438);
						if (value.t !== 'string') throw new VbaHostError(13);
						return sheet.rename(value.v);
					}
					if (member === 'Visible') {
						if (!sheet.setVisible) throw new VbaHostError(438);
						const flag = value.t === 'boolean' ? (value.v ? -1 : 0) : officeIndex(value);
						if (![-1, 0, 2].includes(flag)) throw new VbaHostError(1004);
						return events.switchSheet(() =>
							sheet.setVisible!(flag === -1 ? 'visible' : flag ? 'veryHidden' : 'hidden'),
						);
					}
					return assign(() => sheet)(member, args, value);
				},
				call: (_member, [replace]) => {
					if (!sheet.activate) throw new VbaHostError(438);
					if (replace && replace.t !== 'missing' && !excelFlag(replace))
						throw new VbaHostError(1004);
					events.switchSheet(() => sheet.activate!());
					return undefined;
				},
				get: officeGetters({
					Name: () => officeText(sheet.name),
					CodeName: () => officeText(sheet.codeName ?? ''),
					Application: () => application,
					Parent: () => workbook,
					Index: () => {
						const index =
							sheet.index ??
							input.sheets().findIndex((s) => (s.identity ?? s) === (sheet.identity ?? sheet)) + 1;
						if (index < 1) throw new VbaHostError(1004);
						return officeLong(index);
					},
					Visible: () => sheetVisibility(sheet.state),
					Type: () => officeLong(sheetTypes.xlWorksheet),
					ProtectContents: () => ({ t: 'boolean', v: !!sheet.protected }),
					Names: names(sheet),
					UsedRange: () => {
						if (!sheet.usedRange) throw new VbaHostError(438);
						const origin = { row: 0, col: 0 };
						return range(sheet, sheet.usedRange() ?? { start: origin, end: origin });
					},
					...sheetRanges(() => sheet),
				}),
			});
		const currentSheet = () => {
			if (input.isAddin?.()) throw new VbaHostError(91);
			const sheet = input.sheets()[input.activeSheet()];
			if (!sheet) throw new VbaHostError(91);
			return sheet;
		};
		const tabs = excelSheets(
			objects,
			input,
			worksheet,
			() => workbook,
			() => application,
		);
		const workbook: VbaWireObject = objects.add('Workbook', {
			get: officeGetters({
				Name: () => officeText(input.name()),
				Application: () => application,
				ReadOnly: () => ({ t: 'boolean', v: input.readOnly() }),
				IsAddin: () => ({ t: 'boolean', v: !!input.isAddin?.() }),
				Names: names(),
				CodeName: () => officeText(input.codeName?.() ?? 'ThisWorkbook'),
				...tabs.getters,
			}),
		});
		const selection = (active: boolean) => {
			const area = input.selection?.(active);
			if (!area) throw new VbaHostError(1004);
			return 'start' in area
				? range(currentSheet(), area)
				: multiple(currentSheet(), unionAreas(area));
		};
		// An installed add-in is ThisWorkbook. Its caller's workbook is outside
		// this host, so never redirect an implicit write into the add-in itself.
		const activeWorkbook: VbaWireObject = input.isAddin?.() ? { t: 'object', id: null } : workbook;
		const open = () => (input.isAddin?.() ? [] : [{ name: input.name() }]);
		const workbooks = officeCollection(objects, 'Workbooks', open, () => workbook, {
			getters: { Application: () => application, Parent: () => application },
		});
		const active =
			(get: (args: readonly VbaWireValue[]) => VbaWireValue) => (args: readonly VbaWireValue[]) => {
				if (input.isAddin?.()) throw new VbaHostError(91);
				return get(args);
			};
		const application: VbaWireObject = objects.add('Application', {
			let: (member, args, value) => {
				if (member === 'EnableEvents') {
					events.enabled = excelFlag(value);
					return;
				}
				return assign(currentSheet)(member, args, value);
			},
			get: officeGetters({
				Name: () => officeText('Microsoft Excel'),
				EnableEvents: () => ({ t: 'boolean', v: events.enabled }),
				...functions,
				Selection: () => selection(false),
				Union: (args) => combineRanges(refs, args, false, multiple),
				Intersect: (args) => combineRanges(refs, args, true, multiple),
				ActiveCell: () => selection(true),
				ActiveWorkbook: () => activeWorkbook,
				Workbooks: ([index]) =>
					index && index.t !== 'missing' ? officeItem(open(), index, () => workbook) : workbooks,
				ThisWorkbook: () => workbook,
				Names: active(names()),
				ActiveSheet: () =>
					input.isAddin?.() ? { t: 'object', id: null } : tabs.getters.ActiveSheet(),
				Sheets: active(tabs.getters.Sheets),
				Charts: active(tabs.getters.Charts),
				Worksheets: active(tabs.getters.Worksheets),
				...sheetRanges(currentSheet),
			}),
		});
		return {
			constants: objects.defineEnum({
				xlSheetVisible: -1,
				xlSheetHidden: 0,
				xlSheetVeryHidden: 2,
				...xlDirection,
				...underlineConstants,
				...referenceStyles,
				...sheetTypes,
				...findConstants,
				...specialCellConstants,
			}),
			globals: [
				{ name: 'Application', object: application },
				...(activeWorkbook.id ? [{ name: 'ActiveWorkbook', object: activeWorkbook }] : []),
			],
			globalObject: application,
			documentObject: tabs.documentObject,
			worksheetEvents: events.worksheetEvents,
			workbookEvents: events.workbookEvents,
		};
	};
}
