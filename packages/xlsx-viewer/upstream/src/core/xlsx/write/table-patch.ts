import { NS, buildXml, elements, parseXml, type XmlElement } from '../../xml/index';
import { formatRange, parseRange, type CellRange } from '../address';
import type { Table, Worksheet } from '../model';
import { writeFormulaText } from '../read/formula-text';
import { readSortState } from '../read/sort-state';
import { isValueListFilterColumn } from '../read/tables';
import { filterColumnXml } from '../slicer/table-filter';
import { sameModel } from './snapshot';
import { bareSortState, sortStateXml } from './sort-state';
import type { StyleWriter } from './styles';
import { tableColumnIds } from './table-column-ids';
import { dropSourceRevisionIds } from './copied-queries';
import { num, xstring } from './xml-out';
import { encodeXstring } from '../../xml/xstring';

const xKids = (parent: XmlElement, local: string): XmlElement[] =>
	elements(parent).filter((e) => e.localName === local);
const xKid = (parent: XmlElement, local: string): XmlElement | undefined => xKids(parent, local)[0];

function setOrRemove(element: XmlElement, name: string, value: string | undefined): void {
	if (value === undefined) element.removeAttribute(name);
	else element.setAttribute(name, value);
}

const flag = (value: boolean | undefined, fallback: boolean): string =>
	(value ?? fallback) ? '1' : '0';

/** Inserts `child` before the first sibling whose local name is in `before` (else appends). */
function insertBefore(parent: XmlElement, child: XmlElement, before: readonly string[]): void {
	const next = elements(parent).find((e) => before.includes(e.localName));
	parent.insertBefore(child, next ?? null);
}

function setChildText(
	doc: Document,
	parent: XmlElement,
	local: string,
	text: string | undefined,
	before: readonly string[],
): void {
	const existing = xKid(parent, local);
	if (text === undefined) {
		if (existing) parent.removeChild(existing);
		return;
	}
	const node = existing ?? doc.createElementNS(NS.x, local);
	node.textContent = text;
	if (!existing) insertBefore(parent, node, before);
}

/** The autoFilter range of a table: the whole table less its totals row. */
export function tableFilterRange(table: Table): CellRange {
	return {
		start: table.range.start,
		end: { ...table.range.end, row: table.range.end.row - (table.totalsRow ? 1 : 0) },
	};
}

/** Matches current columns to their original XML nodes without relying on mutable names. */
function sourceColumnsForPatch(
	root: XmlElement,
	table: Table,
	names: readonly string[],
): (XmlElement | undefined)[] {
	const list = xKid(root, 'tableColumns');
	const source = list ? xKids(list, 'tableColumn') : [];
	const byId = new Map(source.map((c) => [Number(c.getAttribute('id')), c]));
	const byName = new Map(source.map((c) => [(c.getAttribute('name') ?? '').toLowerCase(), c]));
	const tracked =
		table.partName !== undefined || table.columns.some((c) => c.sourceId !== undefined);
	const used = new Set<XmlElement>();
	return names.map((name, index) => {
		const id = table.columns[index]?.sourceId;
		const match =
			id !== undefined
				? byId.get(id)
				: tracked
					? undefined
					: source.length === names.length
						? source[index]
						: byName.get(name.toLowerCase());
		if (!match || used.has(match)) return undefined;
		used.add(match);
		return match;
	});
}

/** Writes the value-list filters of the model; other criteria stay as read. */
function syncColumnFilters(doc: Document, filter: XmlElement, table: Table): void {
	table.columns.forEach((column, index) => {
		const node = xKids(filter, 'filterColumn').find(
			(n) => Number(n.getAttribute('colId')) === index,
		);
		const simple = node !== undefined && isValueListFilterColumn(node);
		if (!column.filter) {
			if (node && simple) filter.removeChild(node);
			return;
		}
		if (node && !simple) return;
		const fresh = parseXml(`<root xmlns="${NS.x}">${filterColumnXml(index, column.filter)}</root>`)
			.documentElement.firstChild as XmlElement;
		const imported = doc.importNode(fresh, true) as XmlElement;
		if (node) filter.replaceChild(imported, node);
		else {
			const next = xKids(filter, 'filterColumn').find(
				(n) => Number(n.getAttribute('colId')) > index,
			);
			if (next) filter.insertBefore(imported, next);
			else insertBefore(filter, imported, ['sortState', 'extLst']);
		}
	});
}

/** Moves criteria with their source columns while preserving unmodelled filter markup. */
function patchAutoFilter(
	doc: Document,
	root: XmlElement,
	table: Table,
	before: CellRange,
	names: readonly string[],
	styles?: StyleWriter,
): void {
	const existing = xKid(root, 'autoFilter');
	if (!table.headerRow) {
		if (existing) root.removeChild(existing);
		return;
	}
	const filter = existing ?? doc.createElementNS(NS.x, 'autoFilter');
	if (table.filterUid && filter.getAttributeNS(NS.xr, 'uid') !== table.filterUid) {
		filter.setAttributeNS(NS.xr, 'xr:uid', table.filterUid);
		const ignored = new Set(
			(root.getAttributeNS(NS.mc, 'Ignorable') ?? '').split(/\s+/).filter(Boolean),
		);
		ignored.add('xr');
		root.setAttributeNS('http://www.w3.org/2000/xmlns/', 'xmlns:xr', NS.xr);
		root.setAttributeNS(NS.mc, 'mc:Ignorable', [...ignored].join(' '));
	}
	const range = tableFilterRange(table);
	filter.setAttribute('ref', formatRange(range));
	const list = xKid(root, 'tableColumns');
	const original = list ? xKids(list, 'tableColumn') : [];
	const current = new Map(sourceColumnsForPatch(root, table, names).map((c, index) => [c, index]));
	for (const column of xKids(filter, 'filterColumn')) {
		const old = original[Number(column.getAttribute('colId') ?? '0')];
		const index = old ? current.get(old) : undefined;
		if (index === undefined) filter.removeChild(column);
		else column.setAttribute('colId', num(index));
	}
	syncColumnFilters(doc, filter, table);
	if (!existing) insertBefore(root, filter, ['sortState', 'tableColumns']);
	const sort = xKid(filter, 'sortState') ?? xKid(root, 'sortState');
	if (table.sortState) {
		const kept = sort && bareSortState(readSortState(sort));
		if (!sameModel(kept, bareSortState(table.sortState))) {
			// The model's sort replaces the kept one (an edit made it).
			sort?.parentNode?.removeChild(sort);
			const xml = sortStateXml(table.sortState, styles).replace(
				'<sortState',
				`<sortState xmlns="${NS.x}"`,
			);
			const fresh = doc.importNode(parseXml(xml, { label: 'XLSX table' }).documentElement, true);
			insertBefore(filter, fresh as XmlElement, ['extLst']);
			return;
		}
	}
	if (!sort) return;
	const moved =
		before.start.row !== table.range.start.row ||
		before.start.col !== table.range.start.col ||
		before.end.col !== table.range.end.col;
	if (moved) {
		sort.parentNode?.removeChild(sort);
		return;
	}
	// Only the row extent changed: stretch the sort range and its conditions to the data rows.
	const firstData = range.start.row + 1;
	const stretch = (ref: string | null): string | undefined => {
		const parsed = ref ? parseRange(ref) : undefined;
		if (!parsed) return undefined;
		return formatRange({
			start: { row: firstData, col: parsed.start.col },
			end: { row: Math.max(firstData, range.end.row), col: parsed.end.col },
		});
	};
	const sortRef = stretch(sort.getAttribute('ref'));
	if (sortRef) sort.setAttribute('ref', sortRef);
	for (const condition of xKids(sort, 'sortCondition')) {
		const ref = stretch(condition.getAttribute('ref'));
		if (ref) condition.setAttribute('ref', ref);
	}
}

const COLUMN_CHILD_ORDER = ['calculatedColumnFormula', 'totalsRowFormula', 'xmlColumnPr', 'extLst'];

/** Reuses surviving source column nodes to retain metadata through renames and axis edits. */
function patchColumns(
	doc: Document,
	root: XmlElement,
	sheet: Worksheet,
	table: Table,
	names: readonly string[],
): void {
	let list = xKid(root, 'tableColumns');
	if (!list) {
		list = doc.createElementNS(NS.x, 'tableColumns');
		insertBefore(root, list, ['tableStyleInfo', 'extLst']);
	}
	const sourceColumns = xKids(list, 'tableColumn');
	const picked = sourceColumnsForPatch(root, table, names);
	const ids = tableColumnIds(
		table,
		names.length,
		picked.map((column) => {
			const id = column?.getAttribute('id');
			return id ? Number(id) : undefined;
		}),
	);
	for (const column of sourceColumns) list.removeChild(column);
	const totalsRow = table.range.end.row;
	names.forEach((name, index) => {
		const column = picked[index] ?? doc.createElementNS(NS.x, 'tableColumn');
		column.setAttribute('id', num(ids[index]!));
		column.setAttribute('name', encodeXstring(name));
		const model = table.columns[index];
		const fn = model?.totalsRowFunction;
		setOrRemove(column, 'totalsRowFunction', fn);
		setOrRemove(column, 'totalsRowLabel', xstring(model?.totalsRowLabel));
		const calculated = model?.calculatedColumnFormula;
		setChildText(
			doc,
			column,
			'calculatedColumnFormula',
			calculated ? writeFormulaText(calculated) : undefined,
			COLUMN_CHILD_ORDER.slice(1),
		);
		if (fn !== 'custom') setChildText(doc, column, 'totalsRowFormula', undefined, []);
		else {
			const cellFormula =
				(table.totalsRow
					? sheet.rows.get(totalsRow)?.get(table.range.start.col + index)?.formula
					: undefined) ?? model?.totalsRowFormula;
			if (cellFormula)
				setChildText(
					doc,
					column,
					'totalsRowFormula',
					writeFormulaText(cellFormula),
					COLUMN_CHILD_ORDER.slice(2),
				);
		}
		list.appendChild(column);
	});
	list.setAttribute('count', num(names.length));
}

function patchStyleInfo(doc: Document, root: XmlElement, table: Table): void {
	let info = xKid(root, 'tableStyleInfo');
	if (!info) {
		info = doc.createElementNS(NS.x, 'tableStyleInfo');
		insertBefore(root, info, ['extLst']);
	}
	setOrRemove(info, 'name', table.styleName);
	info.setAttribute('showFirstColumn', flag(table.showFirstColumn, false));
	info.setAttribute('showLastColumn', flag(table.showLastColumn, false));
	info.setAttribute('showRowStripes', flag(table.showRowStripes, true));
	info.setAttribute('showColumnStripes', flag(table.showColumnStripes, false));
}

/**
 * Rewrites a table part read from the source package, changing only the modelled attributes
 * (id, names, range, header/totals rows, columns, style) and keeping everything else: the
 * autoFilter criteria and sort state, dxf ids, `totalsRowFormula`, `xr:uid`s and `extLst`.
 * Returns `undefined` when the source XML cannot be read (the caller then writes a fresh part).
 */
export function patchTableXml(
	sourceXml: string,
	sheet: Worksheet,
	table: Table,
	id: number,
	names: readonly string[],
	styles?: StyleWriter,
): string | undefined {
	let doc: Document;
	try {
		doc = parseXml(sourceXml, { label: 'XLSX table' });
	} catch {
		return undefined;
	}
	const root = doc.documentElement;
	if (root.localName !== 'table') return undefined;
	if (table.copiedFrom && !table.partName) dropSourceRevisionIds(root);
	const before = parseRange(root.getAttribute('ref') ?? '') ?? table.range;
	root.setAttribute('id', num(id));
	root.setAttribute('name', table.name);
	root.setAttribute('displayName', table.displayName || table.name);
	root.setAttribute('ref', formatRange(table.range));
	setOrRemove(root, 'headerRowCount', table.headerRow ? undefined : '0');
	if (table.totalsRow) {
		root.setAttribute('totalsRowCount', '1');
		root.removeAttribute('totalsRowShown');
	} else {
		root.removeAttribute('totalsRowCount');
		if (!root.hasAttribute('totalsRowShown')) root.setAttribute('totalsRowShown', '0');
	}
	patchAutoFilter(doc, root, table, before, names, styles);
	patchColumns(doc, root, sheet, table, names);
	patchStyleInfo(doc, root, table);
	return buildXml(doc);
}
