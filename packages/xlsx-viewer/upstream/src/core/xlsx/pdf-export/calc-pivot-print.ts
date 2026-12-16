import { RELATIONSHIP_TYPES } from '../../opc/index';
import { elements, parseXml, type XmlElement } from '../../xml/index';
import { parseRange, rangeContains, rangesIntersect } from '../address';
import { getCell } from '../cells';
import type { CellView } from '../layout/types';
import type { PivotTable, Workbook, Worksheet } from '../model';
import { formatValue } from '../numfmt';
import { pivotGrid } from '../pivot/aggregate';
import { pivotRowFields } from '../pivot/axes';
import { ENGLISH_PIVOT_CAPTIONS } from '../pivot/captions';
import { PIVOT_AGGREGATES } from '../pivot/data';
import { subtotalFromItem } from '../pivot/subtotals';
import type { SourceIndex } from '../read/package';
import { att, boolAttr, decodeEscapes, numAttr, xChildren, xFirst } from '../read/xml-util';
import { pivotSourceFormats } from './calc-pivot-formats';
import type { PdfCellView } from './paint-cell';
import { refreshCalcTabularPivot, type CalcPivotRefresh } from './calc-pivot-refresh';
import {
	FRAME,
	RULE,
	TOTAL,
	pivotCell,
	type PivotPrintLayout,
	type PivotRow,
} from './calc-pivot-style';

const entries = (root: XmlElement, group: string, item: string): XmlElement[] => {
	const parent = xFirst(root, group);
	return parent ? xChildren(parent, item) : [];
};

function emptyPageFilter(
	root: XmlElement,
	location: XmlElement | undefined,
	pivotFields: readonly XmlElement[],
	cacheFields: readonly XmlElement[],
): boolean {
	const pages = entries(root, 'pageFields', 'pageField');
	if (pages.length !== 1 || numAttr(location, 'rowPageCount') !== 1) return false;
	const field = numAttr(pages[0], 'fld') ?? -1;
	const pivotField = pivotFields[field];
	const shared = xFirst(cacheFields[field], 'sharedItems');
	if (!pivotField || !shared) return false;
	const items = entries(pivotField, 'items', 'item');
	const selected = numAttr(pages[0], 'item');
	const visible =
		selected === undefined
			? items.filter((item) => !boolAttr(item, 'h', false) && numAttr(item, 'x') !== undefined)
			: [items[selected]];
	if (visible.length !== 1) return false;
	const index = numAttr(visible[0], 'x') ?? -1;
	return elements(shared)[index]?.localName === 'm';
}

function cachedLayout(
	workbook: Workbook,
	sheetIndex: number,
	source: SourceIndex,
	part: string,
	pivot: PivotTable | undefined,
	refreshes: CalcPivotRefresh[],
): PivotPrintLayout | undefined {
	const xml = source.text(part);
	if (!xml) return undefined;
	const { documentElement: root } = parseXml(xml);
	const location = xFirst(root, 'location');
	const range = parseRange(att(location, 'ref') ?? '');
	const firstDataRow = numAttr(location, 'firstDataRow');
	const firstDataCol = numAttr(location, 'firstDataCol');
	if (
		!range ||
		firstDataRow === undefined ||
		!Number.isInteger(firstDataRow) ||
		firstDataRow < 0 ||
		firstDataRow > range.end.row - range.start.row + 1 ||
		firstDataCol === undefined ||
		!Number.isInteger(firstDataCol) ||
		firstDataCol < 0 ||
		firstDataCol > range.end.col - range.start.col
	)
		return undefined;
	const fields = entries(root, 'rowFields', 'field');
	const columnFields = entries(root, 'colFields', 'field');
	// Calc lays these compact cross-tabs out in separate row-label columns. The saved geometry
	// has only one label column, so leave its cached view intact.
	if (
		firstDataCol === 1 &&
		fields.length > 1 &&
		boolAttr(root, 'compact', true) &&
		columnFields.some((field) => (numAttr(field, 'x') ?? -1) >= 0)
	)
		return undefined;
	const measures = entries(root, 'dataFields', 'dataField');
	const measure = measures.length === 1 ? measures[0] : undefined;
	const dataOnRows = boolAttr(root, 'dataOnRows', false);
	const compactHeader =
		measure &&
		dataOnRows &&
		firstDataRow === 2 &&
		!columnFields.length &&
		firstDataCol > 0 &&
		firstDataCol === range.end.col - range.start.col &&
		!workbook.sheets[sheetIndex]!.merges.some((merge) => rangesIntersect(merge, range));
	const fieldIndex = numAttr(fields[0], 'x');
	const cachePart = source.targetOfType(part, RELATIONSHIP_TYPES.pivotCacheDefinition);
	const cacheXml = (measure || fields.length === 1) && cachePart && source.text(cachePart);
	const cache = cacheXml ? parseXml(cacheXml).documentElement : undefined;
	const cacheFields = cache ? entries(cache, 'cacheFields', 'cacheField') : [];
	let singleField: string | undefined;
	if (fields.length === 1 && fieldIndex !== undefined && fieldIndex >= 0) {
		const raw = att(cacheFields[fieldIndex], 'name');
		singleField = pivot?.rowField ?? (raw ? decodeEscapes(raw) : undefined);
	}
	const measureIndex = numAttr(measure, 'fld') ?? -1;
	const measureName = att(measure, 'name');
	const sourceName = att(cacheFields[measureIndex], 'name');
	const aggregate = PIVOT_AGGREGATES.find((entry) => entry === (att(measure, 'subtotal') ?? 'sum'));
	const measureCaption =
		!measureName && sourceName && aggregate
			? `${ENGLISH_PIVOT_CAPTIONS.functions[aggregate]} - ${decodeEscapes(sourceName)}`
			: undefined;
	const singleMeasureHeader = compactHeader
		? measureName
			? decodeEscapes(measureName)
			: measureCaption
		: undefined;
	const pivotFields = entries(root, 'pivotFields', 'pivotField');
	const formats = pivotSourceFormats(workbook, sheetIndex, cache);
	const inheritedFormats = singleMeasureHeader
		? [
				...fields.slice(0, firstDataCol).map((entry) => {
					const index = numAttr(entry, 'x') ?? -1;
					return att(pivotFields[index], 'numFmtId') === undefined ? formats(index) : undefined;
				}),
				att(measure, 'numFmtId') === undefined ? formats(measureIndex) : undefined,
			]
		: undefined;
	const cols = entries(root, 'colItems', 'i');
	const grand = cols.map((item, i) => (att(item, 't') === 'grand' ? i : -1)).filter((i) => i >= 0);
	const rowItems = entries(root, 'rowItems', 'i');
	const rows = rowItems.map((item): PivotRow => {
		const type = att(item, 't');
		return {
			kind:
				type === 'grand'
					? 'grand'
					: type === 'default' || subtotalFromItem(type ?? null) !== undefined
						? 'subtotal'
						: 'detail',
			groupStart: (numAttr(item, 'r') ?? 0) === 0,
		};
	});
	const emptyRows = new Set<number>();
	if (fields.length === 1 && fieldIndex !== undefined) {
		const field = pivotFields[fieldIndex];
		const shared = xFirst(cacheFields[fieldIndex], 'sharedItems');
		if (field && shared) {
			const members = entries(field, 'items', 'item');
			const values = elements(shared);
			for (const [index, item] of rowItems.entries()) {
				const label = xFirst(item, 'x');
				if (!label || rows[index]?.kind !== 'detail') continue;
				const member = members[numAttr(label, 'v') ?? 0];
				const value = values[numAttr(member, 'x') ?? -1];
				if (value?.localName === 'm') emptyRows.add(index);
			}
		}
	}
	const layout: PivotPrintLayout = {
		range,
		firstDataRow,
		firstDataCol,
		rows,
		...(emptyRows.size ? { emptyRows } : {}),
		grandCol: grand.length === 1 ? grand[0]! + firstDataCol : undefined,
		rowFields: fields.length,
		grouped: rows.some(({ groupStart }) => !groupStart),
		singleField,
		grandCaption: decodeEscapes(att(root, 'grandTotalCaption') ?? TOTAL),
		dataOnRows,
		...(singleMeasureHeader ? { singleMeasureHeader } : {}),
		...(measureCaption && firstDataCol === range.end.col - range.start.col
			? { measureCaption }
			: {}),
		...(inheritedFormats?.length === firstDataCol + 1 ? { inheritedFormats } : {}),
		...(emptyPageFilter(root, location, pivotFields, cacheFields) ? { emptyPageFilter: true } : {}),
	};
	if (cache && !pivot) {
		try {
			const refresh = refreshCalcTabularPivot(workbook, sheetIndex, root, cache, layout);
			if (refresh) refreshes.push(refresh);
		} catch {
			// Keep the cached report when the source cannot be refreshed for printing.
		}
	}
	return layout;
}

function editedLayout(pivot: PivotTable): PivotPrintLayout | undefined {
	const grid = pivotGrid(pivot);
	const rowFields = pivotRowFields(pivot).length;
	const firstDataCol = grid.rowLabelColumns ?? 1;
	if (firstDataCol === 1 && rowFields > 1 && pivot.columnField) return undefined;
	const grand = grid.columnEntries?.findIndex(({ kind }) => kind === 'grand') ?? -1;
	const pageOffset = pivot.pageFilter ? 2 : 0;
	return {
		range: {
			start: {
				...pivot.location.start,
				row: pivot.location.start.row + pageOffset,
			},
			end: pivot.location.end,
		},
		firstDataRow: grid.firstDataRow - pageOffset,
		firstDataCol,
		rows: (grid.rowEntries ?? []).map((entry, i, rows): PivotRow => ({
			kind:
				entry.type === 'grand'
					? 'grand'
					: !entry.type || entry.type === 'blank'
						? 'detail'
						: 'subtotal',
			groupStart: entry.indices[0] !== rows[i - 1]?.indices[0],
		})),
		grandCol: grand < 0 ? undefined : grand + firstDataCol,
		rowFields,
		grouped: rowFields > 1,
		singleField: rowFields === 1 ? pivot.rowField : undefined,
		grandCaption: pivot.captions?.grandTotal ?? TOTAL,
		dataOnRows: pivot.valuesAxis === 'rows',
	};
}

/** Paint the cached report cells, including reports whose pivot cache cannot be refreshed. */
export function calcPivotPrint(workbook: Workbook, sheetIndex: number, source?: SourceIndex) {
	const sheet = workbook.sheets[sheetIndex]!;
	const layouts: PivotPrintLayout[] = [];
	const refreshes: CalcPivotRefresh[] = [];
	const modeled = sheet.pivotTables ?? [];
	const byPart = new Map(modeled.map((pivot) => [pivot.partName, pivot]));
	const loaded = new Set<PivotTable>();
	if (source && sheet.partName) {
		for (const rel of source.rels(sheet.partName).values()) {
			if (rel.type !== RELATIONSHIP_TYPES.pivotTable) continue;
			const part = source.target(sheet.partName, rel);
			if (!part) continue;
			const pivot = byPart.get(part);
			if (pivot?.dirty || (!pivot && sheet.preserved.get('source:pivotTables')?.includes(part)))
				continue;
			try {
				const layout = cachedLayout(workbook, sheetIndex, source, part, pivot, refreshes);
				if (layout) {
					layouts.push(layout);
					if (pivot) loaded.add(pivot);
				}
			} catch {
				// A malformed preserved definition cannot supply print styling.
			}
		}
	}
	for (const pivot of modeled) {
		if (loaded.has(pivot)) continue;
		const layout = editedLayout(pivot);
		if (layout) layouts.push(layout);
	}
	if (!layouts.length) return undefined;
	const view = (row: number, col: number, viewAt: (row: number, col: number) => CellView) => {
		const pivot = layouts.find(({ range }) => rangeContains(range, { row, col }));
		if (pivot?.singleMeasureHeader)
			return singleMeasureCell(pivot, workbook, sheet, row, col, viewAt);
		const view = viewAt(row, col);
		const filter =
			!pivot &&
			layouts.find(
				({ emptyPageFilter, range }) =>
					emptyPageFilter &&
					row === range.start.row - 2 &&
					(col === range.start.col || col === range.start.col + 1),
			);
		if (filter) {
			if (col === filter.range.start.col) return { ...view, borders: {} };
			return {
				...view,
				text: '(empty)',
				borders: { top: RULE, right: RULE, bottom: RULE, left: RULE },
			};
		}
		return pivot ? pivotCell(pivot, row, col, view) : view;
	};
	return { view, refreshes };
}

function singleMeasureCell(
	pivot: PivotPrintLayout,
	workbook: Workbook,
	sheet: Worksheet,
	row: number,
	col: number,
	viewAt: (row: number, col: number) => CellView,
): PdfCellView {
	if (row === pivot.range.end.row)
		return { ...viewAt(row, col), text: '', overflow: false, borders: {} };
	const c = col - pivot.range.start.col;
	const first = row === pivot.range.start.row;
	let view = viewAt(row + 1, col);
	const format = pivot.inheritedFormats?.[c];
	const value = getCell(sheet, row + 1, col)?.value;
	if (!first && format && typeof value === 'number') {
		const { generalValue: _general, ...style } = view;
		view = {
			...style,
			text: formatValue(value, format, { date1904: workbook.date1904, calendar: 'calc' }).text,
		};
	}
	const printed = pivotCell(pivot, row + 1, col, view);
	const caption = first && c === pivot.firstDataCol ? pivot.singleMeasureHeader : undefined;
	const total =
		c === 0 && view.text && pivot.rows[row - pivot.range.start.row - 1]?.kind === 'grand';
	return {
		...printed,
		text: caption || (total ? pivot.grandCaption : printed.text),
		...(caption ? { hAlign: 'left', overflow: true } : {}),
		...(!first && c < pivot.firstDataCol && pivot.firstDataCol > 1
			? { hAlign: 'left', indentPx: c + 1 < pivot.firstDataCol ? 13 : 0 }
			: {}),
		numberOverflow: '###',
		borders: { ...printed.borders, ...(first ? { top: FRAME } : {}) },
	};
}
