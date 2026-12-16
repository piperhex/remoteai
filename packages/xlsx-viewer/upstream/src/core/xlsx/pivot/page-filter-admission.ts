import { children, elements, first, NS, type XmlElement } from '../../xml/index';
import type { CellValue, PivotTable } from '../model';
import { pivotColumnFields, pivotRowFields, pivotValueKey } from './data';
import { pivotMeasures } from './measures';
import { expandDateGroups } from './date-groups';
import { groupLabelsOf } from './groups';
import { pivotGrid, type PivotRowEntry } from './aggregate';
import { pivotValuesIndex } from './axes';
import { PIVOT_SUBTOTALS } from './subtotals';
import { remapPivotRowEntries } from './values-axis';
import { booleanAttribute } from '../../drawingml/dom';
const integer = (value: string | null, fallback?: number) =>
	value === null
		? (fallback ?? NaN)
		: /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value))
			? Number(value)
			: NaN;
/** Page profiles retain every axis field item; visible row/column indexes refer to that list. */
export function assertPageAxisItems(
	root: XmlElement,
	pivot: PivotTable,
	shared: CellValue[][],
	cache: XmlElement,
	recordRoot: XmlElement,
): void {
	if (!pivot.pageFilter) return;
	const literals = (node: XmlElement) => {
		const raw = node.getAttribute('v');
		if (
			(node.localName === 'x' && (raw === null || !/^\d+$/.test(raw.trim()))) ||
			(node.localName === 'b' && !['0', '1'].includes(raw ?? '')) ||
			(node.localName === 'n' &&
				(raw === null || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw.trim())))
		)
			throw new Error('Unmodeled report cache literal');
		for (const child of elements(node)) literals(child);
	};
	literals(cache);
	literals(recordRoot);
	const cacheFields = children(first(cache, 'cacheFields', NS.x)!, 'cacheField', NS.x);
	// Date groups add derived fields after the database ones; their items are the group labels.
	const all = expandDateGroups(pivot).fields;
	const derived = all
		.slice(pivot.fields.length)
		.map((name): CellValue[] => groupLabelsOf(pivot, name) ?? []);
	const sharedAll = [...shared, ...derived];
	const columnFields = pivotColumnFields(pivot);
	for (const name of columnFields) {
		const column = children(first(root, 'pivotFields', NS.x)!, 'pivotField', NS.x)[
			all.indexOf(name)
		];
		const list = first(column, 'extLst', NS.x);
		const extensions = list ? children(list, 'ext', NS.x) : [];
		if (
			extensions.some((extension) =>
				children(
					extension,
					'pivotField',
					'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main',
				).some((field) => {
					const raw = field.getAttribute('fillDownLabels');
					if (raw !== null && !['0', '1', 'false', 'true'].includes(raw.trim()))
						throw new Error('Invalid report column label repetition');
					return booleanAttribute(field, 'fillDownLabels') === true;
				}),
			)
		)
			throw new Error('Repeated report column labels are preserved');
	}
	if (
		// Calculated fields follow the source and date group fields.
		integer(first(cache, 'cacheFields', NS.x)?.getAttribute('count') ?? null) !==
			all.length + (pivot.formulaFields?.length ?? 0) + Number(!!pivot.calculatedField) ||
		integer(cache.getAttribute('recordCount')) !== pivot.records.length ||
		integer(recordRoot.getAttribute('count')) !== pivot.records.length
	)
		throw new Error('Inconsistent report cache counts');
	for (const name of [...pivotRowFields(pivot), ...columnFields, pivot.pageFilter.field].filter(
		Boolean,
	)) {
		const field = all.indexOf(name!);
		if (
			field < pivot.fields.length &&
			integer(first(cacheFields[field], 'sharedItems', NS.x)?.getAttribute('count') ?? null) !==
				shared[field]!.length
		)
			throw new Error('Inconsistent report shared-item counts');
	}
	for (const name of ['rowFields', 'colFields']) {
		const list = first(root, name, NS.x);
		if (list && integer(list.getAttribute('count')) !== children(list, 'field', NS.x).length)
			throw new Error('Inconsistent report axis counts');
	}
	const grid = pivotGrid(pivot);
	const fields = children(first(root, 'pivotFields', NS.x)!, 'pivotField', NS.x);
	const axisValues = (name: string, axis: string, visible: CellValue[]) => {
		const f = all.indexOf(name),
			node = fields[f]!,
			list = first(node, 'items', NS.x),
			items = children(list!, 'item', NS.x),
			values = groupLabelsOf(pivot, name) ?? sharedAll[f]!,
			count = values.length;
		if (node.getAttribute('axis') !== axis) throw new Error('Inconsistent report axis field');
		const defaults = node.getAttribute('defaultSubtotal') !== '0';
		if (
			!list ||
			integer(list.getAttribute('count')) !== items.length ||
			items.length !== count + Number(defaults)
		)
			throw new Error('Incomplete page-axis field items');
		const data = items.slice(0, count).map((item) => {
			const i = integer(item.getAttribute('x'));
			if (item.hasAttribute('t') || !Number.isInteger(i) || i >= count)
				throw new Error('Invalid page-axis cache item');
			return values[i]!;
		});
		if (
			new Set(data.map(pivotValueKey)).size !== count ||
			(defaults &&
				(items.at(-1)?.getAttribute('t') !== 'default' || items.at(-1)?.hasAttribute('x')))
		)
			throw new Error('Invalid page-axis default item');
		const indices = new Map(data.map((v, i) => [pivotValueKey(v), i]));
		return visible.map((value) => {
			const index = indices.get(pivotValueKey(value));
			if (index === undefined) throw new Error('Unknown page-axis item');
			return index;
		});
	};
	const read = (name: string) => {
		const list = first(root, name, NS.x),
			items = children(list!, 'i', NS.x);
		if (!list || integer(list.getAttribute('count')) !== items.length)
			throw new Error('Invalid page-axis item count');
		return items;
	};
	const rowAxes = pivotRowFields(pivot).map((name, level) =>
			axisValues(name, 'axisRow', grid.axisItems![level]!),
		),
		rowItems = read('rowItems');
	// Values on rows add a level (holding measure indexes, which need no remapping).
	const valuesAt = pivotValuesIndex(pivot);
	const levelAxes: (number[] | null)[] = [...rowAxes];
	if (valuesAt >= 0) levelAxes.splice(valuesAt, 0, null);
	const entries: PivotRowEntry[] = grid.rowEntries
		? remapPivotRowEntries(grid.rowEntries, levelAxes)
		: [
				...rowAxes[0]!.map((index) => ({ indices: [index] })),
				{ indices: [0], type: 'grand' as const },
			];
	if (rowItems.length !== entries.length) throw new Error('Invalid page row items');
	let previousRow: number[] = [];
	rowItems.forEach((item, i) => {
		const expected = entries[i]!;
		const xs = children(item, 'x', NS.x).map((x) => integer(x.getAttribute('v'), 0)),
			prefix = integer(item.getAttribute('r'), 0);
		const type =
			expected.type === undefined ||
			expected.type === 'default' ||
			expected.type === 'grand' ||
			expected.type === 'blank'
				? expected.type
				: PIVOT_SUBTOTALS[expected.type].item;
		if (
			item.getAttribute('t') !== (type ?? null) ||
			!Number.isInteger(prefix) ||
			prefix < 0 ||
			prefix > previousRow.length ||
			prefix >= expected.indices.length ||
			(expected.type === 'grand' && prefix !== 0) ||
			integer(item.getAttribute('i'), 0) !== (expected.measure ?? 0) ||
			JSON.stringify([...previousRow.slice(0, prefix), ...xs]) !== JSON.stringify(expected.indices)
		)
			throw new Error('Unmodeled page row item');
		previousRow = expected.type === 'grand' ? [] : expected.indices;
	});
	const measures = valuesAt >= 0 ? 1 : pivotMeasures(pivot).length;
	const columns = columnFields.map((name, level) =>
		axisValues(name, 'axisCol', grid.columnAxisItems![level]!),
	);
	const expected: { path: number[]; type: string | null }[] = [];
	if (columns.length) {
		for (const entry of grid.columnEntries ?? []) {
			const group = entry.path.map((index, level) => columns[level]![index]!);
			const type =
				entry.kind === 'grand'
					? 'grand'
					: entry.kind === 'leaf'
						? null
						: entry.fn
							? PIVOT_SUBTOTALS[entry.fn].item
							: 'default';
			for (let m = 0; m < measures; m++)
				expected.push({
					type,
					path: entry.kind === 'leaf' && measures > 1 ? [...group, m] : group,
				});
		}
	} else for (let m = 0; m < measures; m++) expected.push({ path: [m], type: null });
	const colItems = read('colItems');
	if (colItems.length !== expected.length) throw new Error('Invalid page column items');
	let previous: number[] = [];
	colItems.forEach((item, i) => {
		const { path, type } = expected[i]!;
		const measure = i % measures;
		const xs = children(item, 'x', NS.x).map((x) => integer(x.getAttribute('v'), 0)),
			prefix = integer(item.getAttribute('r'), 0);
		if (
			integer(item.getAttribute('i'), 0) !== measure ||
			!Number.isInteger(prefix) ||
			prefix < 0 ||
			prefix > previous.length ||
			(type !== 'grand' && prefix >= path.length)
		)
			throw new Error('Invalid page column prefix');
		if (type === 'grand') {
			if (item.getAttribute('t') !== 'grand' || prefix !== 0 || xs.length !== 1 || xs[0] !== 0)
				throw new Error('Unmodeled page grand item');
			previous = [];
			return;
		}
		const values =
			!columns.length && measures === 1 && xs.length === 0 && prefix === 0
				? [0]
				: [...previous.slice(0, prefix), ...xs];
		if (item.getAttribute('t') !== type || JSON.stringify(values) !== JSON.stringify(path))
			throw new Error('Unmodeled page column item');
		previous = values;
	});
}
