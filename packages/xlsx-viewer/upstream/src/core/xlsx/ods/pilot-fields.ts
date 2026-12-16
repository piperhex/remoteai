// ODF 1.3 `9.6. A data layout field is the Values axis, not a source column.
import type {
	CellValue,
	PivotAggregate,
	PivotFieldGroup,
	PivotFieldSubtotals,
	PivotItemFilter,
	PivotPageFilter,
	PivotTable,
	PivotValueField,
} from '../model';
import { PIVOT_AGGREGATES } from '../pivot/aggregates';
import { pivotCaption, pivotItemLabel, pivotValueKey } from '../pivot/data';
import { normalizedFieldSubtotals } from '../pivot/subtotals';
import { NS, attr, child, is, kids } from './odf';

export const pilotAttr = (el: Element | undefined, key: string) => attr(el, NS.table, key);
export const enabled = (el: Element | undefined, key: string, fallback = false) => {
	const raw = pilotAttr(el, key);
	return raw === undefined ? fallback : raw === 'true' || raw === '1';
};
export const pilotFunction = (name: PivotAggregate) =>
	name.toLowerCase().replace('stddev', 'stdev');
export const memberName = (value: CellValue) =>
	value === null || value === '' ? '' : String(pivotItemLabel(value));

function aggregate(node: Element): PivotAggregate {
	const fn = pilotAttr(node, 'function');
	const value = PIVOT_AGGREGATES.find((name) => pilotFunction(name) === fn);
	if (!value) throw new Error('Unknown summary function');
	return value;
}

type Cache = Pick<PivotTable, 'source' | 'fields' | 'records'>;

/** Names in ODF are text. Match them to typed cache entries only when unambiguous. */
function itemLookup(cache: Cache, field: string) {
	const index = cache.fields.indexOf(field);
	const items = new Map<string, CellValue>();
	for (const row of cache.records) {
		const item = row[index] ?? null;
		const key = memberName(item);
		const previous = items.get(key);
		if (previous !== undefined && pivotValueKey(previous) !== pivotValueKey(item))
			throw new Error('Ambiguous filter item');
		items.set(key, item);
	}
	return (text: string) => {
		const value = items.get(text);
		if (value === undefined) throw new Error('Unknown filter item');
		return value;
	};
}

function subtotalsOf(level: Element | undefined): PivotAggregate[] | undefined {
	const entries = kids(child(level, NS.table, 'data-pilot-subtotals'));
	if (entries.length === 1 && pilotAttr(entries[0], 'function') === 'auto') return undefined;
	return entries.map(aggregate);
}

function numberGroup(node: Element, field: string): PivotFieldGroup {
	const start = Number(pilotAttr(node, 'start'));
	const end = Number(pilotAttr(node, 'end'));
	const by = Number(pilotAttr(node, 'step'));
	if (
		kids(node).length ||
		pilotAttr(node, 'grouped-by') ||
		![start, end, by].every(Number.isSafeInteger) ||
		by < 1 ||
		start >= end
	)
		throw new Error('Unsupported field grouping');
	return { field, start, end, by };
}

export function pilotFields(
	node: Element,
	cache: Cache,
	name: string,
	location: PivotTable['location'],
) {
	const rows: string[] = [];
	const columns: string[] = [];
	const measures: PivotValueField[] = [];
	const totals: PivotFieldSubtotals[] = [];
	const filters: PivotItemFilter[] = [];
	const groups: PivotFieldGroup[] = [];
	const axes = new Set<string>();
	let layout: string | undefined;
	let blankRows: boolean | undefined;
	let page: PivotPageFilter | undefined;
	let values: { axis: string; position: number } | undefined;
	for (const entry of kids(node)) {
		if (!is(entry, NS.table, 'data-pilot-field')) continue;
		const axis = pilotAttr(entry, 'orientation') ?? 'hidden';
		if (axis === 'hidden') continue;
		if (enabled(entry, 'is-data-layout-field')) {
			if (values || (axis !== 'row' && axis !== 'column')) throw new Error('Invalid Values axis');
			values = { axis, position: axis === 'row' ? rows.length : columns.length };
			continue;
		}
		const field = pilotAttr(entry, 'source-field-name');
		if (
			!field ||
			!cache.fields.includes(field) ||
			child(entry, NS.table, 'data-pilot-field-reference')
		)
			throw new Error('Unknown or calculated field');
		const level = child(entry, NS.table, 'data-pilot-level');
		const group = child(entry, NS.table, 'data-pilot-groups');
		if (axis === 'data') {
			if (group || measures.length >= 16) throw new Error('Unsupported measure');
			const fn = aggregate(entry);
			const caption = attr(entry, NS.tableooo, 'display-name') || pivotCaption(fn, field);
			measures.push({ field, aggregate: fn, caption });
			continue;
		}
		if (axes.has(field) || axes.size >= 128) throw new Error('Invalid report axes');
		axes.add(field);
		if (group) groups.push(numberGroup(group, field));
		if (
			enabled(level, 'show-empty') ||
			enabled(child(level, NS.table, 'data-pilot-display-info'), 'enabled') ||
			pilotAttr(child(level, NS.table, 'data-pilot-sort-info'), 'sort-mode') === 'data'
		)
			throw new Error('Unsupported field display');
		const hidden: string[] = [];
		for (const member of kids(child(level, NS.table, 'data-pilot-members'))) {
			if (!enabled(member, 'show-details', true)) throw new Error('Collapsed field');
			if (!enabled(member, 'display', true)) hidden.push(pilotAttr(member, 'name') ?? '');
		}
		if (hidden.length) filters.push({ field, hidden: hidden.map(itemLookup(cache, field)) });
		if (axis === 'page') {
			if (page) throw new Error('Multiple page fields');
			page = { field };
			const selected = pilotAttr(entry, 'selected-page');
			if (selected !== undefined) page.item = itemLookup(cache, field)(selected);
			continue;
		}
		if (axis === 'row') {
			rows.push(field);
			const info = child(level, NS.table, 'data-pilot-layout-info');
			if (info) {
				const mode = pilotAttr(info, 'layout-mode') ?? 'tabular-layout';
				const blanks = enabled(info, 'add-empty-lines');
				if (
					(layout && layout !== mode) ||
					(blankRows !== undefined && blankRows !== blanks) ||
					!['tabular-layout', 'outline-subtotals-top', 'outline-subtotals-bottom'].includes(mode)
				)
					throw new Error('Mixed report layout');
				layout = mode;
				blankRows = blanks;
			}
		} else if (axis === 'column') columns.push(field);
		else throw new Error('Unknown orientation');
		const functions = subtotalsOf(level);
		if (functions) totals.push({ field, functions });
	}
	const [first, ...additional] = measures;
	const grand = pilotAttr(node, 'grand-total') ?? 'both';
	if (
		!first ||
		!rows[0] ||
		!['both', 'row', 'column', 'none'].includes(grand) ||
		(values?.axis === 'column' && values.position !== columns.length && additional.length)
	)
		throw new Error('Unsupported report layout');
	const pivot: PivotTable = {
		...cache,
		name,
		location,
		rowField: rows[0],
		layout: layout?.startsWith('outline') ? 'outline' : 'tabular',
		subtotalPosition: layout === 'outline-subtotals-top' ? 'top' : 'bottom',
		valueField: first.field,
		valueCaption: first.caption,
		aggregate: first.aggregate,
		display: {
			rowGrandTotals: grand === 'both' || grand === 'row',
			colGrandTotals: grand === 'both' || grand === 'column',
			blankRows: !!blankRows,
		},
	};
	if (rows[1]) pivot.secondRowField = rows[1];
	if (rows.length > 2) pivot.moreRowFields = rows.slice(2);
	if (columns[0]) pivot.columnField = columns[0];
	if (columns.length > 1) pivot.moreColumnFields = columns.slice(1);
	if (additional.length) {
		pivot.additionalValues = additional;
		if (values?.axis === 'row') {
			pivot.valuesAxis = 'rows';
			pivot.valuesPosition = values.position;
		}
	}
	if (page) pivot.pageFilter = page;
	if (filters.length) pivot.itemFilters = filters;
	if (groups.length) pivot.fieldGroups = groups;
	if (totals.length) pivot.fieldSubtotals = normalizedFieldSubtotals(totals);
	return pivot;
}
