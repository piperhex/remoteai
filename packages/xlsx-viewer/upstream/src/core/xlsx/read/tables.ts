import { elements, NS, parseReadOnlyXml, type XmlElement } from '../../xml/index';
import { parseRange } from '../address';
import { hasFilterCriteria } from '../filter-menu';
import { readFilterColumn } from './filter-columns';
import type { DifferentialStyle, Table, TableColumn } from '../model';
import { readSortState } from './sort-state';
import { readFormulaText } from './formula-text';
import { att, xAtt, boolAttr, numAttr, xChildren, xFirst } from './xml-util';

/** Reads a table part; `undefined` when it has no usable range. */
export function parseTable(
	xml: string,
	partName: string,
	dxfs?: readonly DifferentialStyle[],
): Table | undefined {
	const root = parseReadOnlyXml(xml, { label: 'XLSX table' }).documentElement;
	const range = parseRange(att(root, 'ref') ?? '');
	if (!range) return undefined;
	const name = att(root, 'name') ?? att(root, 'displayName') ?? 'Table';
	const columns: TableColumn[] = xChildren(xFirst(root, 'tableColumns') ?? root, 'tableColumn').map(
		(node) => {
			const column: TableColumn = { name: xAtt(node, 'name') ?? '' };
			const uid = node.getAttributeNS(NS.xr3, 'uid');
			if (uid) column.uid = uid;
			const id = numAttr(node, 'id');
			if (id !== undefined && Number.isInteger(id) && id >= 0) column.sourceId = id;
			const fn = att(node, 'totalsRowFunction');
			if (fn && fn !== 'none') column.totalsRowFunction = fn;
			const label = xAtt(node, 'totalsRowLabel');
			if (label !== undefined) column.totalsRowLabel = label;
			const total = xFirst(node, 'totalsRowFormula');
			if (total) column.totalsRowFormula = readFormulaText(total.textContent ?? '');
			const calculated = xFirst(node, 'calculatedColumnFormula');
			if (calculated)
				column.calculatedColumnFormula = readFormulaText(calculated.textContent ?? '');
			return column;
		},
	);
	const table: Table = {
		id: numAttr(root, 'id') ?? 1,
		name,
		displayName: att(root, 'displayName') ?? name,
		range,
		headerRow: (numAttr(root, 'headerRowCount') ?? 1) > 0,
		totalsRow: (numAttr(root, 'totalsRowCount') ?? 0) > 0,
		columns,
		partName,
	};
	readColumnFilters(root, table, dxfs);
	const info = xFirst(root, 'tableStyleInfo');
	if (info) {
		const style = att(info, 'name');
		if (style) table.styleName = style;
		table.showRowStripes = boolAttr(info, 'showRowStripes', false);
		table.showColumnStripes = boolAttr(info, 'showColumnStripes', false);
		table.showFirstColumn = boolAttr(info, 'showFirstColumn', false);
		table.showLastColumn = boolAttr(info, 'showLastColumn', false);
	}
	return table;
}

/** Value-list column filters become `TableColumn.filter`; any other criteria stay in the part. */
function readColumnFilters(
	root: XmlElement,
	table: Table,
	dxfs?: readonly DifferentialStyle[],
): void {
	const filter = xFirst(root, 'autoFilter');
	const uid = filter?.getAttributeNS(NS.xr, 'uid');
	if (uid) table.filterUid = uid;
	const sortState = readSortState(xFirst(filter, 'sortState') ?? xFirst(root, 'sortState'), dxfs);
	if (sortState) table.sortState = sortState;
	for (const node of filter ? xChildren(filter, 'filterColumn') : []) {
		const column = table.columns[numAttr(node, 'colId') ?? -1];
		const filters = xChildren(node, 'filters');
		const simple = column && isValueListFilterColumn(node);
		if (!simple) {
			table.filterNotModeled = true;
			if (column && hasFilterCriteria(readFilterColumn(node, dxfs)))
				column.hasOpaqueFilterCriteria = true;
			continue;
		}
		const values = xChildren(filters[0]!, 'filter').map((child) => xAtt(child, 'val') ?? '');
		column.filter = {
			values,
			...(boolAttr(filters[0], 'blank', false) ? { blank: true } : {}),
		};
	}
}

/** A `filterColumn` holding only `<filters>` with plain `val` entries (what a slicer writes). */
export function isValueListFilterColumn(node: XmlElement): boolean {
	const filters = xChildren(node, 'filters');
	return (
		filters.length === 1 &&
		elements(node).length === 1 &&
		!att(node, 'hiddenButton') &&
		att(filters[0], 'calendarType') === undefined &&
		elements(filters[0]!).every(
			(child) =>
				child.localName === 'filter' && child.attributes.length === 1 && child.hasAttribute('val'),
		)
	);
}
