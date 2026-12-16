// Named sheet views (the Sheet View group of Excel's View tab): a part per sheet listing
// each view's name and GUID with the filters and sorts it applies.
import { elements, NS, type XmlElement } from '../../xml/index';
import { parseRange } from '../address';
import { hasFilterCriteria } from '../filter-menu';
import { readFilterColumn } from './filter-columns';
import { att, boolAttr, numAttr, selfContainedXml, xAtt } from './xml-util';
import { isWorkbookTooLargeError, parseReadOnlyDataXml } from './limits';
import type { NamedSheetView, SheetViewFilter, Table, Worksheet } from '../model';
import type { SourceIndex } from './package';

export const NAMED_SHEET_VIEW_REL =
	'http://schemas.microsoft.com/office/2019/04/relationships/namedSheetView';
export const NAMED_SHEET_VIEWS_NS =
	'http://schemas.microsoft.com/office/spreadsheetml/2019/namedsheetviews';

// A changed view is written from the model. Keep a view with extension
// attributes, nested criteria or unsupported operators as its original XML.
function modeled(node: XmlElement, ...names: string[]) {
	return Array.from(node.attributes).every(
		({ name }) => name === 'xmlns' || name.startsWith('xmlns:') || names.includes(name),
	);
}

function modeledCriteria(filter: XmlElement) {
	if (
		!modeled(filter, 'colId', 'hiddenButton', 'showButton') ||
		!boolAttr(filter, 'showButton', true)
	)
		return false;
	const [criteria, extra] = elements(filter);
	if (!criteria) return true;
	if (extra || criteria.namespaceURI !== NS.x) return false;
	const items = elements(criteria);
	if (items.some((child) => child.namespaceURI !== NS.x || elements(child).length)) return false;
	switch (criteria.localName) {
		case 'filters':
			return (
				modeled(criteria, 'blank') &&
				items.every((item) =>
					item.localName === 'filter'
						? modeled(item, 'val') && att(item, 'val') !== undefined
						: item.localName === 'dateGroupItem' &&
							modeled(item, 'year', 'month', 'day', 'hour', 'minute', 'second', 'dateTimeGrouping'),
				)
			);
		case 'customFilters':
			return (
				modeled(criteria, 'and') &&
				items.length > 0 &&
				items.length <= 2 &&
				items.every(
					(item) =>
						item.localName === 'customFilter' &&
						modeled(item, 'operator', 'val') &&
						att(item, 'val') !== undefined,
				)
			);
		case 'dynamicFilter':
			return !items.length && modeled(criteria, 'type', 'val', 'maxVal') && !!att(criteria, 'type');
		case 'top10':
			return (
				!items.length &&
				modeled(criteria, 'top', 'percent', 'val', 'filterVal') &&
				numAttr(criteria, 'val') !== undefined
			);
		default:
			return false;
	}
}

/** MS-XLSX 2.3.8.2. A revision id survives table renumbering and column moves.
 * A duplicate id is ambiguous, so keep that view intact without activating it. */
function identities(sheet: Worksheet) {
	const byUid = new Map<string, number | null>();
	const byId = new Map<number, Table | null>();
	const byColumn = new Map<Table, Map<string, number | null>>();
	function remember(map: Map<string, number | null>, uid: string | undefined, id: number) {
		if (!uid) return;
		const key = uid.toLowerCase();
		map.set(key, map.has(key) ? null : id);
	}
	remember(byUid, sheet.autoFilter?.uid, 0);
	for (const table of sheet.tables) {
		if (!table.headerRow) continue;
		remember(byUid, table.filterUid, table.id);
		byId.set(table.id, byId.has(table.id) ? null : table);
		const columns = new Map<string, number | null>();
		table.columns.forEach((column, index) => remember(columns, column.uid, index));
		byColumn.set(table, columns);
	}
	return (id: string, fallback: number | undefined) => {
		const resolved = byUid.get(id.toLowerCase());
		if (resolved === null) return;
		const tableId = resolved ?? fallback ?? 0;
		const table = tableId ? byId.get(tableId) : undefined;
		if (tableId ? !table : !sheet.autoFilter) return;
		const range = table?.range ?? sheet.autoFilter!.range;
		return {
			tableId,
			range,
			id: (table ? table.filterUid : sheet.autoFilter?.uid) ?? id,
			offset(node: XmlElement, position: number | undefined) {
				const key = att(node, 'id');
				const matched = table && key ? byColumn.get(table)?.get(key.toLowerCase()) : undefined;
				const offset = matched === undefined ? position : matched;
				if (offset === null || offset === undefined || offset > range.end.col - range.start.col)
					return;
				return offset;
			},
		};
	};
}

function filtersOf(
	view: XmlElement,
	resolve?: ReturnType<typeof identities>,
): SheetViewFilter[] | undefined {
	if (!modeled(view, 'id', 'name')) return;
	const filters: SheetViewFilter[] = [];
	const owners = new Set<number>();
	for (const node of elements(view)) {
		if (node.namespaceURI !== NAMED_SHEET_VIEWS_NS || node.localName !== 'nsvFilter') return;
		if (!modeled(node, 'filterId', 'tableId', 'ref')) return;
		const id = att(node, 'filterId');
		if (!id) return;
		const fallback = numAttr(node, 'tableId');
		const target = resolve?.(id, fallback);
		if (resolve && !target) return;
		const tableId = target?.tableId ?? fallback ?? 0;
		const range = tableId ? undefined : (target?.range ?? parseRange(att(node, 'ref') ?? ''));
		if ((!tableId && !range) || owners.has(tableId)) return;
		owners.add(tableId);
		const entry: SheetViewFilter = {
			id: target?.id ?? id,
			columns: [],
			...(tableId ? { tableId } : {}),
			...(range ? { range: structuredClone(range) } : {}),
		};
		const seen = new Set<number>();
		for (const column of elements(node)) {
			if (column.namespaceURI === NAMED_SHEET_VIEWS_NS && column.localName === 'sortRules') {
				if (!modeled(column, 'caseSensitive', 'sortMethod')) return;
				if (entry.sort || (att(column, 'sortMethod') ?? 'none') !== 'none') return;
				const levels: NonNullable<SheetViewFilter['sort']>['levels'] = [];
				const sorted = new Set<number>();
				for (const rule of elements(column)) {
					if (rule.namespaceURI !== NAMED_SHEET_VIEWS_NS || rule.localName !== 'sortRule') return;
					if (!modeled(rule, 'id', 'colId')) return;
					const [condition, extra] = elements(rule);
					if (
						!condition ||
						extra ||
						condition.namespaceURI !== NAMED_SHEET_VIEWS_NS ||
						!modeled(condition, 'ref', 'descending', 'sortBy', 'customList') ||
						condition.localName !== 'sortCondition' ||
						elements(condition).length ||
						(att(condition, 'sortBy') ?? 'value') !== 'value' ||
						!parseRange(att(condition, 'ref') ?? '')
					)
						return;
					const position = numAttr(rule, 'colId');
					const offset = target ? target.offset(rule, position) : position;
					if (
						offset === undefined ||
						offset < 0 ||
						!Number.isInteger(offset) ||
						sorted.has(offset) ||
						sorted.size >= 64
					)
						return;
					sorted.add(offset);
					const customList = xAtt(condition, 'customList');
					levels.push({
						offset,
						...(boolAttr(condition, 'descending') && { descending: true }),
						...(customList && { customList }),
					});
				}
				if (levels.length)
					entry.sort = {
						levels,
						...(boolAttr(column, 'caseSensitive') && { caseSensitive: true }),
					};
				continue;
			}
			if (column.namespaceURI !== NAMED_SHEET_VIEWS_NS || column.localName !== 'columnFilter')
				return;
			if (!modeled(column, 'id', 'colId')) return;
			const [filter, extra] = elements(column);
			if (
				!filter ||
				extra ||
				filter.namespaceURI !== NAMED_SHEET_VIEWS_NS ||
				filter.localName !== 'filter'
			)
				return;
			const position = numAttr(column, 'colId') ?? numAttr(filter, 'colId');
			const offset = target ? target.offset(column, position) : position;
			if (offset === undefined || !Number.isInteger(offset) || offset < 0 || seen.has(offset))
				return;
			seen.add(offset);
			if (!modeledCriteria(filter)) return;
			const criterion = readFilterColumn(filter);
			const [criteria] = elements(filter);
			if (
				criteria?.localName === 'filters' &&
				elements(criteria).length !==
					(criterion.values?.length ?? 0) + (criterion.dateGroups?.length ?? 0)
			)
				return;
			if (
				criteria &&
				criterion.custom &&
				elements(criteria).some(
					(item, i) =>
						(att(item, 'operator') ?? 'equal') !== criterion.custom?.conditions[i]?.operator,
				)
			)
				return;
			if (
				(!hasFilterCriteria(criterion) && !criterion.hiddenButton) ||
				(tableId && (!criterion.values || criterion.dateGroups || criterion.hiddenButton))
			)
				return;
			delete criterion.sourceXml;
			entry.columns.push({ ...criterion, offset });
		}
		filters.push(entry);
	}
	return filters;
}

/** The named sheet views of a sheet part, in file order; empty when it has none. */
export function readNamedSheetViews(
	source: SourceIndex,
	sheetPart: string,
	maxElements?: number,
	blockChanges?: () => void,
	sheet?: Worksheet,
): NamedSheetView[] {
	const views: NamedSheetView[] = [];
	const ids = new Set<string>();
	let found = false;
	const resolve = sheet && identities(sheet);
	for (const rel of source.rels(sheetPart).values()) {
		if (rel.type !== NAMED_SHEET_VIEW_REL) continue;
		if (found) blockChanges?.();
		found = true;
		const part = source.target(sheetPart, rel);
		const xml = part ? source.text(part) : undefined;
		if (!xml || !part || source.rels(part).size) {
			blockChanges?.();
			continue;
		}
		try {
			const root = parseReadOnlyDataXml(xml, 'XLSX named sheet views', maxElements).documentElement;
			if (root.namespaceURI !== NAMED_SHEET_VIEWS_NS || root.localName !== 'namedSheetViews')
				blockChanges?.();
			if (
				elements(root).some(
					(node) =>
						node.namespaceURI !== NAMED_SHEET_VIEWS_NS ||
						!['namedSheetView', 'extLst'].includes(node.localName),
				)
			)
				blockChanges?.();
			for (const node of Array.from(
				root.getElementsByTagNameNS(NAMED_SHEET_VIEWS_NS, 'namedSheetView'),
			)) {
				const name = node.getAttribute('name');
				const id = node.getAttribute('id') ?? '';
				if (node.parentNode !== root || !id || ids.has(id.toLowerCase()) || !name) blockChanges?.();
				ids.add(id.toLowerCase());
				const filters = filtersOf(node, resolve);
				if (name)
					views.push({
						id,
						name,
						sourceXml: selfContainedXml(node),
						...(filters ? { filters } : {}),
					});
			}
		} catch (error) {
			if (isWorkbookTooLargeError(error)) throw error;
			blockChanges?.();
			// An unreadable part is still kept; it only goes unlisted.
		}
	}
	return views;
}
