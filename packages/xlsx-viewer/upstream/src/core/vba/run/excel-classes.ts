import type { VbaHostObjects } from './host-objects';
import { officeCollectionClass, officeIndexedProperty } from './office';
import { defineFormatClasses } from './excel-format';
import { functionMembers } from './excel-functions';

/** The product object model available to this workbook's interpreter. */
export function defineExcelClasses(objects: VbaHostObjects): void {
	defineFormatClasses(objects);
	const tabs = ['Sheets', 'Worksheets', 'Charts'].map(officeIndexedProperty);
	const rangeMember = {
		name: 'Range',
		get: true,
		let: true,
		params: ['Cell1', 'Cell2'],
		required: 1,
	};
	const sheetMembers = [
		officeIndexedProperty('Names'),
		rangeMember,
		{ name: 'Cells', get: true, let: true, params: ['RowIndex', 'ColumnIndex'] },
		officeIndexedProperty('Rows'),
		officeIndexedProperty('Columns'),
	] as const;
	objects.defineClass({
		name: 'WorksheetFunction',
		members: functionMembers,
	});
	objects.defineClass({
		name: 'Application',
		members: [
			{ name: 'WorksheetFunction', get: true },
			{ name: 'EnableEvents', get: true, let: true },
			...functionMembers,
			{ name: 'Name', get: true },
			{ name: 'ActiveCell', get: true },
			{ name: 'Selection', get: true },
			{ name: 'ActiveWorkbook', get: true },
			officeIndexedProperty('Workbooks'),
			...['Union', 'Intersect'].map((name) => ({
				name,
				get: true,
				required: 2,
				params: Array.from({ length: 30 }, (_, i) => `Arg${i + 1}`),
			})),
			{ name: 'ThisWorkbook', get: true },
			{ name: 'ActiveSheet', get: true },
			...tabs,
			...sheetMembers,
		],
	});
	objects.defineClass({
		name: 'Workbook',
		members: [
			{ name: 'Name', get: true },
			{ name: 'Application', get: true },
			{ name: 'ReadOnly', get: true },
			{ name: 'IsAddin', get: true },
			{ name: 'CodeName', get: true },
			{ name: 'ActiveSheet', get: true },
			officeIndexedProperty('Names'),
			...tabs,
		],
	});
	for (const collection of ['Workbooks', 'Worksheets', 'Sheets', 'Charts'])
		officeCollectionClass(objects, collection, [
			{ name: 'Application', get: true },
			{ name: 'Parent', get: true },
		]);
	for (const name of ['Chart', 'Sheet'])
		objects.defineClass({
			name,
			members: ['Name', 'CodeName', 'Application', 'Parent', 'Index', 'Visible', 'Type'].map(
				(name) => ({ name, get: true }),
			),
		});
	officeCollectionClass(objects, 'Names');
	officeCollectionClass(objects, 'Areas', [
		{ name: 'Application', get: true },
		{ name: 'Parent', get: true },
	]);
	objects.defineClass({
		name: 'Name',
		defaultMember: 'Value',
		members: [
			'Application',
			'Parent',
			'Name',
			'Visible',
			'Comment',
			'Value',
			'RefersTo',
			'RefersToRange',
		].map((name) => ({ name, get: true })),
	});
	objects.defineClass({
		name: 'Worksheet',
		members: [
			{ name: 'Name', get: true, let: true },
			{ name: 'Activate', call: true },
			{ name: 'Select', call: true, params: ['Replace'] },
			{ name: 'CodeName', get: true },
			{ name: 'Parent', get: true },
			{ name: 'Application', get: true },
			{ name: 'Index', get: true },
			{ name: 'Type', get: true },
			{ name: 'Visible', get: true, let: true },
			{ name: 'ProtectContents', get: true },
			{ name: 'UsedRange', get: true },
			...sheetMembers,
		],
	});
	objects.defineClass({
		name: 'Range',
		defaultMember: 'Item',
		enumerable: true,
		members: [
			officeIndexedProperty('Areas'),
			rangeMember,
			{ name: 'SpecialCells', get: true, params: ['Type', 'Value'], required: 1 },
			{ name: 'Value', get: true, let: true, params: [] },
			{ name: 'Value2', get: true, let: true, params: [] },
			{ name: 'Formula', get: true, let: true },
			{ name: 'FormulaR1C1', get: true, let: true },
			{ name: 'Formula2', get: true, let: true },
			{ name: 'Formula2R1C1', get: true, let: true },
			{ name: 'Select', call: true },
			{ name: 'Activate', call: true },
			{ name: 'HasFormula', get: true },
			{ name: 'Text', get: true },
			{ name: 'NumberFormat', get: true, let: true },
			{ name: 'Font', get: true, params: [] },
			{ name: 'Interior', get: true, params: [] },
			{ name: 'WrapText', get: true, let: true, params: [] },
			{ name: 'ClearFormats', call: true, get: true, params: [] },
			{ name: 'HasArray', get: true },
			{ name: 'CurrentArray', get: true },
			{ name: 'MergeArea', get: true },
			{ name: 'MergeCells', get: true, let: true },
			{ name: 'Merge', call: true, params: ['Across'] },
			{ name: 'UnMerge', call: true, params: [] },
			{ name: 'Locked', get: true },
			{ name: 'FormulaHidden', get: true },
			{ name: 'Application', get: true },
			{
				name: 'Address',
				get: true,
				params: ['RowAbsolute', 'ColumnAbsolute', 'ReferenceStyle', 'External', 'RelativeTo'],
			},
			{ name: 'Row', get: true },
			{ name: 'Column', get: true },
			{ name: 'Worksheet', get: true },
			{ name: 'Parent', get: true },
			{ name: 'Item', get: true, let: true, params: ['RowIndex', 'ColumnIndex'] },
			{ name: 'Cells', get: true, let: true, params: ['RowIndex', 'ColumnIndex'] },
			{ name: 'Rows', get: true, params: ['Index'] },
			{ name: 'Columns', get: true, params: ['Index'] },
			{ name: 'Offset', get: true, params: ['RowOffset', 'ColumnOffset'] },
			{ name: 'Resize', get: true, params: ['RowSize', 'ColumnSize'] },
			{ name: 'Count', get: true },
			{ name: 'CountLarge', get: true },
			{ name: 'EntireRow', get: true },
			{ name: 'EntireColumn', get: true },
			{ name: 'CurrentRegion', get: true },
			{
				name: 'Find',
				get: true,
				required: 1,
				params: [
					'What',
					'After',
					'LookIn',
					'LookAt',
					'SearchOrder',
					'SearchDirection',
					'MatchCase',
					'MatchByte',
					'SearchFormat',
				],
			},
			{ name: 'FindNext', get: true, params: ['After'] },
			{ name: 'FindPrevious', get: true, params: ['After'] },
			{ name: 'End', get: true, params: ['Direction'], required: 1 },
			{ name: 'ClearContents', call: true, params: [] },
		],
	});
}
