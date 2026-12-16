import { elements, type XmlElement } from '../../xml/index';
import { rangesIntersect } from '../address';
import { getCell } from '../cells';
import { effectiveStyleId } from '../layout/cell-view';
import type { CellValue, Workbook } from '../model';
import { formatValue, isDateFormat } from '../numfmt';
import { pivotGrid, type PivotGrid } from '../pivot/aggregate';
import { pivotSourceData, pivotValueKey, PIVOT_AGGREGATES } from '../pivot/data';
import { pivotCacheItemValue } from '../pivot/read-cache';
import { pivotSourceRange } from '../pivot/source';
import { fieldSubtotalsOf } from '../pivot/subtotal-read';
import { att, boolAttr, decodeEscapes, numAttr, xFirst, xChildren } from '../read/xml-util';
import { styleAt } from '../styles';
import { pivotSourceReference } from './calc-pivot-formats';
import { TOTAL, type PivotPrintLayout } from './calc-pivot-style';

export interface CalcPivotRefresh {
	saved: PivotPrintLayout;
	grid: PivotGrid;
	sourceSheet: number;
}

const entries = (root: XmlElement, group: string, item: string): XmlElement[] => {
	const container = xFirst(root, group);
	return container ? xChildren(container, item) : [];
};

function hiddenItems(field: XmlElement, cacheField: XmlElement, date1904: boolean): CellValue[] {
	const shared = xFirst(cacheField, 'sharedItems');
	const values = shared ? elements(shared) : [];
	return entries(field, 'items', 'item').flatMap((item) => {
		const index = numAttr(item, 'x');
		if (!boolAttr(item, 'h', false) || index === undefined) return [];
		const value = values[index];
		if (!value) throw new Error('Invalid pivot filter member');
		return [pivotCacheItemValue(value, date1904)];
	});
}

/** Calc addresses a date filter member by its displayed name. When names collide, its sorted
 * member lookup uses the last member, leaving earlier times with that same name visible. */
export function calcHiddenDates(
	values: readonly CellValue[],
	hidden: readonly CellValue[],
	dateLabel: (serial: number) => string,
): ReadonlySet<string> | undefined {
	const last = new Map<string, number>();
	const collisions = new Set<string>();
	for (const value of values) {
		if (typeof value !== 'number') continue;
		const label = dateLabel(value);
		const previous = last.get(label);
		if (previous !== undefined && previous !== value) collisions.add(label);
		if (previous === undefined || value > previous) last.set(label, value);
	}
	if (!hidden.some((value) => typeof value === 'number' && collisions.has(dateLabel(value))))
		return undefined;
	const result = new Set<string>();
	for (const value of hidden) {
		const member = typeof value === 'number' ? last.get(dateLabel(value)) : value;
		if (member !== undefined) result.add(pivotValueKey(member));
	}
	return result;
}

/** Rebuild a local tabular report whose blank date page filter has ambiguous display names. */
export function refreshCalcTabularPivot(
	workbook: Workbook,
	sheetIndex: number,
	root: XmlElement,
	cache: XmlElement,
	saved: PivotPrintLayout,
): CalcPivotRefresh | undefined {
	const sheet = workbook.sheets[sheetIndex]!;
	if (
		!saved.emptyPageFilter ||
		saved.dataOnRows ||
		saved.firstDataRow !== 1 ||
		boolAttr(root, 'compact', true) ||
		boolAttr(root, 'outline', false) ||
		xFirst(root, 'colFields') ||
		xFirst(root, 'filters') ||
		sheet.merges.some((range) => rangesIntersect(range, saved.range))
	)
		return undefined;
	const measure = entries(root, 'dataFields', 'dataField');
	const rowFields = entries(root, 'rowFields', 'field');
	const fields = entries(root, 'pivotFields', 'pivotField');
	const cacheFields = entries(cache, 'cacheFields', 'cacheField');
	const page = entries(root, 'pageFields', 'pageField')[0];
	const pageField = numAttr(page, 'fld') ?? -1;
	const valueField = numAttr(measure[0], 'fld') ?? -1;
	const rowIndices = rowFields.map((field) => numAttr(field, 'x') ?? -1);
	const aggregate = PIVOT_AGGREGATES.find((key) => key === (att(measure[0], 'subtotal') ?? 'sum'));
	const reference = pivotSourceReference(cache);
	if (
		!reference ||
		!aggregate ||
		measure.length !== 1 ||
		rowFields.length !== saved.firstDataCol ||
		saved.range.end.col - saved.range.start.col !== saved.firstDataCol ||
		(att(measure[0], 'showDataAs') ?? 'normal') !== 'normal' ||
		att(page, 'item') !== undefined ||
		![pageField, valueField, ...rowIndices].every((index) => fields[index] && cacheFields[index]) ||
		cacheFields.some((field) => xFirst(field, 'fieldGroup') || att(field, 'formula'))
	)
		return undefined;
	const src = pivotSourceData(workbook, sheetIndex, reference);
	const { sheet: inputIndex, range } = pivotSourceRange(workbook, sheetIndex, reference);
	const input = workbook.sheets[inputIndex]!;
	if (input === sheet && rangesIntersect(range, saved.range)) return undefined;
	if (
		src.fields.length !== cacheFields.length ||
		src.fields.some((name, i) => name !== decodeEscapes(att(cacheFields[i], 'name') ?? ''))
	)
		return undefined;
	const dateRow = src.records.findIndex((row) => typeof row[pageField] === 'number');
	const format =
		dateRow < 0
			? undefined
			: styleAt(
					workbook,
					effectiveStyleId(input, range.start.row + 1 + dateRow, range.start.col + pageField),
				).numFmt;
	if (!format || !isDateFormat(format)) return undefined;
	const date1904 = workbook.date1904;
	const pageHidden = calcHiddenDates(
		src.records.map((record) => record[pageField] ?? null),
		hiddenItems(fields[pageField]!, cacheFields[pageField]!, date1904),
		(serial) => formatValue(serial, format, { date1904, calendar: 'calc' }).text,
	);
	if (!pageHidden?.size) return undefined;
	const hiddenRows = rowIndices.map(
		(index) =>
			new Set(hiddenItems(fields[index]!, cacheFields[index]!, date1904).map(pivotValueKey)),
	);
	const records = src.records.filter(
		(record) =>
			!pageHidden.has(pivotValueKey(record[pageField] ?? null)) &&
			rowIndices.every((index, i) => !hiddenRows[i]!.has(pivotValueKey(record[index] ?? null))),
	);
	const [rowField, secondRowField, ...moreRowFields] = rowIndices.map((i) => src.fields[i]!);
	if (!rowField || !records.length) return undefined;
	const grid = pivotGrid({
		...src,
		records,
		name: att(root, 'name') ?? '',
		rowField,
		...(secondRowField ? { secondRowField, moreRowFields } : {}),
		valueField: src.fields[valueField]!,
		valueCaption:
			saved.measureCaption ?? decodeEscapes(att(measure[0], 'name') ?? src.fields[valueField]!),
		aggregate,
		layout: 'tabular',
		location: saved.range,
		fieldSubtotals: fieldSubtotalsOf(
			rowIndices.map((i) => fields[i]!),
			rowIndices.map((i) => src.fields[i]),
		),
		repeatLabels: false,
		display: { colGrandTotals: boolAttr(root, 'rowGrandTotals', true) },
		captions: { grandTotal: TOTAL, subtotal: '{0} Result' },
	});
	const extra = grid.values.length - (saved.range.end.row - saved.range.start.row + 1);
	const extension = {
		start: { ...saved.range.start, row: saved.range.end.row + 1 },
		end: { ...saved.range.end, row: saved.range.end.row + extra },
	};
	if (extra > 0) {
		if (sheet.merges.some((merge) => rangesIntersect(merge, extension))) return undefined;
		for (let row = extension.start.row; row <= extension.end.row; row++)
			for (let col = extension.start.col; col <= extension.end.col; col++)
				if (getCell(sheet, row, col)?.value != null || getCell(sheet, row, col)?.formula)
					return undefined;
	}
	return { saved, grid, sourceSheet: inputIndex };
}
