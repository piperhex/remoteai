import type { CellRange } from '../../xlsx/address';
import { areaCollection, boundedAreas, editAreas, sheetAreas, unionAreas } from './excel-areas';
import { rangeFormat } from './excel-format';
import { excelFind } from './excel-find';
import type { excelEvents } from './excel-events';
import { specialCells } from './excel-special-cells';
import {
	containingGroup,
	excelFlag,
	groupProperty,
	setMerge,
	setNumberFormat,
} from './excel-groups';
import { commonProperty, MAX_RANGE_ITEMS, rangeValues, readRange } from './excel-values';
import { ExcelArea, type RangeReferences, worksheetArea, type RangeUnit } from './excel-range';
import { VbaHostError, type VbaHostHandler, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeLong, officeText } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

export const xlDirection = { xlDown: -4121, xlToLeft: -4159, xlToRight: -4161, xlUp: -4162 };
const directions = new Map([
	[xlDirection.xlDown, 'ctrlDown'],
	[xlDirection.xlToLeft, 'ctrlLeft'],
	[xlDirection.xlToRight, 'ctrlRight'],
	[xlDirection.xlUp, 'ctrlUp'],
] as const);

export function excelRanges(
	objects: VbaHostObjects,
	refs: RangeReferences,
	input: { name(): string; readOnly(): boolean },
	application: () => VbaWireObject,
	worksheet: (sheet: VbaWorksheetPort) => VbaWireObject,
	{ changed, select }: Pick<ReturnType<typeof excelEvents>, 'changed' | 'select'>,
) {
	const find = excelFind(refs, (sheet, area) => range(sheet, area));
	function multiple(
		sheet: VbaWorksheetPort,
		areas: readonly CellRange[],
		unit: RangeUnit = 'cell',
	) {
		if (!areas.length) throw new VbaHostError(1004);
		return range(sheet, areas[0]!, unit, areas);
	}
	const write = (sheet: VbaWorksheetPort, target: ExcelArea, value: VbaWireValue) => {
		if (input.readOnly()) throw new VbaHostError(1004, 'The workbook is read-only.');
		sheet.write(target.area, rangeValues(value, target.rows, target.cols));
	};
	const assignAreas = (
		sheet: VbaWorksheetPort,
		areas: readonly CellRange[],
		value: VbaWireValue,
	) => {
		if (areas.length > 1 && value.t === 'array') throw new VbaHostError(1004);
		editAreas(sheet, areas, (area) => write(sheet, new ExcelArea(area), value));
		changed(sheet, areas);
	};
	const range = (
		sheet: VbaWorksheetPort,
		area: CellRange,
		unit: RangeUnit = 'cell',
		areas: readonly CellRange[] = [area],
	): VbaWireObject => {
		const pieces = areas.map((piece) => new ExcelArea(piece, unit));
		const bounds = pieces[0]!;
		const count = pieces.reduce((sum, piece) => sum + piece.count, 0);
		const single = () => {
			if (areas.length !== 1) throw new VbaHostError(1004);
			return area;
		};
		const common = (read: (piece: CellRange) => VbaWireValue): VbaWireValue => {
			boundedAreas(areas);
			const first = read(area);
			if (first.t === 'null') return first;
			for (const part of areas.slice(1)) {
				const next = read(part);
				if (next.t !== first.t || !('v' in first) || !('v' in next) || next.v !== first.v)
					return { t: 'null' };
			}
			return first;
		};
		const item = ([row, col]: readonly VbaWireValue[]) => range(sheet, bounds.item(row, col));
		const relative = ([first, second]: readonly VbaWireValue[]) =>
			sheetAreas(refs, sheet, first, second, area.start);
		const subset =
			(kind: RangeUnit) =>
			([row, col]: readonly VbaWireValue[]) =>
				!row || row.t === 'missing'
					? kind === 'cell'
						? multiple(sheet, areas)
						: range(sheet, area, kind)
					: range(sheet, bounds.item(row, col, kind), kind);
		const read = () => readRange(area, (row, col) => sheet.read(row, col));
		const protection = (key: 'locked' | 'hidden') => {
			if (!sheet.protection) throw new VbaHostError(438);
			return common((piece) =>
				commonProperty(piece, (row, col) => sheet.protection!(row, col, key)),
			);
		};
		const formula = (row: number, col: number) => {
			if (!sheet.formula) throw new VbaHostError(438);
			return sheet.formula(row, col);
		};
		const formulas = (relative: boolean) =>
			readRange(area, (row, col) => {
				const expression = formula(row, col);
				if (expression === undefined) return sheet.read(row, col);
				if (!relative) return `=${expression}`;
				const converted = sheet.formulaR1C1?.(row, col);
				if (converted === undefined) throw new VbaHostError(438);
				return `=${converted}`;
			});
		const format = rangeFormat(
			objects,
			sheet,
			areas,
			common,
			input,
			application,
			(): VbaWireObject => handle,
		);
		const handler: VbaHostHandler = {
			get: officeGetters({
				...format.getters,
				Value: read,
				Value2: read,
				Application: application,
				Areas: ([index]) =>
					areaCollection(
						objects,
						application(),
						handle,
						areas,
						(part) => range(sheet, part),
						index,
					),
				Formula: () => formulas(false),
				FormulaR1C1: () => formulas(true),
				Formula2: () => formulas(false),
				Formula2R1C1: () => formulas(true),
				HasFormula: () =>
					common((piece) => commonProperty(piece, (row, col) => formula(row, col) !== undefined)),
				HasArray: () => common((piece) => groupProperty(sheet, piece, 'array')),
				CurrentArray: () => range(sheet, containingGroup(sheet, single(), 'array')),
				MergeArea: () => range(sheet, containingGroup(sheet, single(), 'merge')),
				MergeCells: () => common((piece) => groupProperty(sheet, piece, 'merge')),
				Locked: () => protection('locked'),
				FormulaHidden: () => protection('hidden'),
				NumberFormat: () => {
					if (!sheet.numberFormat) throw new VbaHostError(438);
					const get = sheet.numberFormat.bind(sheet);
					return common((piece) => commonProperty(piece, get));
				},
				Text: () => {
					if (!sheet.text) throw new VbaHostError(438);
					const format = sheet.numberFormat?.bind(sheet);
					if (format && common((piece) => commonProperty(piece, format)).t === 'null')
						return { t: 'null' };
					const get = sheet.text.bind(sheet);
					return common((piece) => commonProperty(piece, get));
				},
				Address: (args) =>
					officeText(areas.map((piece) => refs.address(sheet, piece, input.name, args)).join(',')),
				Row: () => officeLong(area.start.row + 1),
				Column: () => officeLong(area.start.col + 1),
				Count: () => {
					if (count > 0x7fffffff) throw new VbaHostError(6);
					return officeLong(count);
				},
				CountLarge: () => ({ t: 'double', v: count }),
				EntireRow: () => multiple(sheet, unionAreas(pieces.map((p) => p.entire('row'))), 'row'),
				EntireColumn: () =>
					multiple(sheet, unionAreas(pieces.map((p) => p.entire('column'))), 'column'),
				CurrentRegion: () => {
					if (sheet.protected) throw new VbaHostError(1004);
					if (!sheet.currentRegion) throw new VbaHostError(438);
					return range(sheet, sheet.currentRegion(area.start));
				},
				Find: (args) => find(sheet, single(), 'Find', args),
				FindNext: (args) => find(sheet, single(), 'FindNext', args),
				FindPrevious: (args) => find(sheet, single(), 'FindPrevious', args),
				End: ([direction]) => {
					if (!sheet.end) throw new VbaHostError(438);
					const key = directions.get(officeIndex(direction));
					if (!key) throw new VbaHostError(1004);
					const cell = sheet.end(area.start, key);
					return range(sheet, { start: cell, end: cell });
				},
				Parent: () => worksheet(sheet),
				Worksheet: () => worksheet(sheet),
				// The default member reads Value with no indices, Item otherwise.
				Item: (args) => (args.length ? item(args) : read()),
				Range: (args) => multiple(sheet, relative(args)),
				SpecialCells: (args) => multiple(sheet, specialCells(sheet, areas, args)),
				Cells: subset('cell'),
				Rows: subset('row'),
				Columns: subset('column'),
				Offset: ([row, col]) =>
					multiple(
						sheet,
						pieces.map((p) => p.offset(row, col)),
						unit,
					),
				Resize: ([row, col]) => range(sheet, new ExcelArea(single(), unit).resize(row, col), unit),
			}),
			let: (member, args, value) => {
				if (input.readOnly()) throw new VbaHostError(1004);
				if (member === 'WrapText') return format.setWrap(value);
				if (member === 'Range') return assignAreas(sheet, relative(args), value);
				if (args.length) {
					if (member !== 'Item' && member !== 'Cells') throw new VbaHostError(1004);
					const target = new ExcelArea(
						bounds.item(args[0], args[1], member === 'Cells' ? 'cell' : unit),
					);
					write(sheet, target, value);
					return changed(sheet, [target.area]);
				}
				if (areas.length > 1 && value.t === 'array') throw new VbaHostError(1004);
				editAreas(sheet, areas, (part) => {
					if (member === 'MergeCells') return setMerge(sheet, part, excelFlag(value));
					if (member === 'NumberFormat') return setNumberFormat(sheet, part, value);
					const piece = new ExcelArea(part);
					if (!member.startsWith('Formula')) return write(sheet, piece, value);
					if (!sheet.writeFormulas) throw new VbaHostError(438);
					const values = rangeValues(value, piece.rows, piece.cols);
					sheet.writeFormulas(part, values, {
						fill: value.t !== 'array',
						r1c1: member.endsWith('R1C1'),
						dynamic: member.startsWith('Formula2'),
					});
				});
				if (member !== 'MergeCells' && member !== 'NumberFormat') changed(sheet, areas);
			},
			call: (member, args) => {
				if (member === 'ClearFormats') return format.getters.ClearFormats();
				if (member === 'Select' || member === 'Activate') {
					if (!sheet.select) throw new VbaHostError(438);
					select(sheet, () => sheet.select!(area, member === 'Activate', areas), areas);
					return undefined;
				}
				if (input.readOnly()) throw new VbaHostError(1004);
				editAreas(sheet, areas, (part) => {
					if (member === 'Merge' || member === 'UnMerge')
						setMerge(sheet, part, member === 'Merge', excelFlag(args[0]));
					else if (member === 'ClearContents' && sheet.clearContents) sheet.clearContents(part);
					else throw new VbaHostError(1004);
				});
				if (member === 'ClearContents') changed(sheet, areas);
				return { t: 'empty' };
			},
			enumerate: () => {
				if (count > MAX_RANGE_ITEMS) throw new VbaHostError(7);
				return pieces.flatMap((piece) =>
					Array.from({ length: piece.count }, (_, i) =>
						range(sheet, piece.item(officeLong(i + 1), undefined)),
					),
				);
			},
		};
		refs.remember(handler, sheet, areas);
		const handle: VbaWireObject = objects.add('Range', handler);
		return handle;
	};
	const sheetRanges = (sheet: () => VbaWorksheetPort) => ({
		Range: ([first, second]: readonly VbaWireValue[]) => {
			const target = sheet();
			return multiple(target, sheetAreas(refs, target, first, second));
		},
		Cells: ([row, col]: readonly VbaWireValue[]) => range(sheet(), worksheetArea('cell', row, col)),
		Rows: ([row]: readonly VbaWireValue[]) => range(sheet(), worksheetArea('row', row), 'row'),
		Columns: ([col]: readonly VbaWireValue[]) =>
			range(sheet(), worksheetArea('column', col), 'column'),
	});
	const assign =
		(sheet: () => VbaWorksheetPort): NonNullable<VbaHostHandler['let']> =>
		(member, [first, second], value) => {
			const target = sheet();
			const areas =
				member === 'Cells'
					? [worksheetArea('cell', first, second)]
					: sheetAreas(refs, target, first, second);
			assignAreas(target, areas, value);
		};
	return { range, multiple, sheetRanges, assign };
}
