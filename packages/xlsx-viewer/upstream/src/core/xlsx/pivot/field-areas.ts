// The four areas of Excel's PivotTable Fields pane (Filters, Columns, Rows, Values) over this
// model: pure moves on a layout that `pivotLayoutPatch` turns into one `updatePivotTable` patch,
// so the pane reuses the model's edit and validation instead of a second implementation.
import type {
	PivotAggregate,
	PivotDateGroup,
	PivotTable,
	PivotTablePatch,
	PivotValueField,
} from '../model';
import { pivotColumnFields, pivotValuesIndex } from './axes';
import { pivotCaption, pivotRowFields } from './data';
import { dateGroupAxisNames } from './date-axes';

export type PivotArea = 'filters' | 'columns' | 'rows' | 'values';
export const PIVOT_AREAS: readonly PivotArea[] = ['filters', 'columns', 'rows', 'values'];

/** Everything the areas hold. `valuesAt` is the Values position among the rows (valuesAxis rows). */
export interface PivotFieldLayout {
	filter?: string;
	columns: string[];
	rows: string[];
	measures: PivotValueField[];
	valuesAxis: 'columns' | 'rows';
	valuesAt: number;
	dateGroups: PivotDateGroup[];
}

export interface PivotAreaItem {
	area: PivotArea;
	/** Position in the area's list, the Values entry of Rows and Columns included. */
	index: number;
	/** `axis-values` is the "Values" entry of Rows or Columns (several value fields). */
	kind: 'field' | 'measure' | 'axis-values' | 'calculated';
	field: string;
	caption: string;
}

export type PivotFieldResult = { layout: PivotFieldLayout } | { error: string };

export const PIVOT_NEEDS_FIELDS = 'A PivotTable needs at least one row field and one value field.';
const ONE_FILTER = 'Only one report filter field is supported.';
const DUPLICATE = 'This field is already in the report.';
const SAME_MEASURE = 'This field is already in Values with this summary.';
const VALUES_ONLY = 'Values can only be in Rows or Columns.';
const LOCKED = 'This calculated field cannot be moved here. Use Calculated Field to change it.';

export function pivotFieldLayout(pivot: PivotTable): PivotFieldLayout {
	const rows = pivotRowFields(pivot);
	const measures = [
		{
			field: pivot.valueField,
			aggregate: pivot.aggregate,
			caption: pivot.valueCaption,
			...(pivot.valueNumberFormat ? { numberFormat: pivot.valueNumberFormat } : {}),
		},
		...(pivot.additionalValues ?? []),
	].map((measure) => ({ ...measure }));
	const rowsAxis = pivot.valuesAxis === 'rows' && measures.length > 1;
	return {
		...(pivot.pageFilter ? { filter: pivot.pageFilter.field } : {}),
		columns: pivotColumnFields(pivot),
		rows,
		measures,
		valuesAxis: rowsAxis ? 'rows' : 'columns',
		valuesAt: rowsAxis ? pivotValuesIndex(pivot) : rows.length,
		dateGroups: structuredClone(pivot.dateGroups ?? []),
	};
}

/** The entries of every area, in the order the pane lists them. */
export function pivotAreaItems(
	layout: PivotFieldLayout,
	calculated?: PivotTable['calculatedField'],
): Record<PivotArea, PivotAreaItem[]> {
	const values = (area: PivotArea, index: number): PivotAreaItem => ({
		area,
		index,
		kind: 'axis-values',
		field: '',
		caption: '',
	});
	const field = (area: PivotArea, name: string, index: number): PivotAreaItem => ({
		area,
		index,
		kind: 'field',
		field: name,
		caption: name,
	});
	const multiple = layout.measures.length > 1;
	const rows = layout.rows.map((name, i) => field('rows', name, i));
	if (multiple && layout.valuesAxis === 'rows') rows.splice(layout.valuesAt, 0, values('rows', 0));
	const columns = layout.columns.map((name, i) => field('columns', name, i));
	if (multiple && layout.valuesAxis === 'columns') columns.push(values('columns', 0));
	const measures: PivotAreaItem[] = layout.measures.map((measure, index) => ({
		area: 'values',
		index,
		kind: 'measure',
		field: measure.field,
		caption: measure.caption,
	}));
	if (calculated)
		measures.push({
			area: 'values',
			index: measures.length,
			kind: 'calculated',
			field: calculated.name,
			caption: calculated.caption,
		});
	const reindex = (list: PivotAreaItem[]) => list.map((item, index) => ({ ...item, index }));
	return {
		filters: layout.filter ? [field('filters', layout.filter, 0)] : [],
		columns: reindex(columns),
		rows: reindex(rows),
		values: measures,
	};
}

/** Date groups replace their field on the axes by derived fields (`Years (Date)`). */
const derivedNames = (layout: PivotFieldLayout, name: string) =>
	layout.dateGroups.filter((group) => group.field === name).flatMap(dateGroupAxisNames);

/** Whether the field has a check mark: it sits in an area, or its date groups do. */
export function pivotFieldChecked(layout: PivotFieldLayout, name: string): boolean {
	const names = [name, ...derivedNames(layout, name)];
	return (
		names.some(
			(n) => n === layout.filter || layout.rows.includes(n) || layout.columns.includes(n),
		) || layout.measures.some((measure) => measure.field === name)
	);
}

/** Source fields for the checklist: derived date group fields are shown under their date field. */
export function pivotChecklistFields(pivot: PivotTable): string[] {
	const derived = new Set((pivot.dateGroups ?? []).flatMap(dateGroupAxisNames));
	return pivot.fields.filter((name) => !derived.has(name));
}

/**
 * Whether a field holds numbers only, as Excel decides where a checked field goes: numbers go to
 * Values, everything else (text, dates, mixed, empty) to Rows. `dates` names date-typed fields.
 */
export function pivotFieldIsNumeric(
	pivot: Pick<PivotTable, 'fields' | 'records'>,
	name: string,
	dates: ReadonlySet<string> = new Set(),
): boolean {
	const index = pivot.fields.indexOf(name);
	if (index < 0 || dates.has(name)) return false;
	let seen = false;
	for (const record of pivot.records) {
		const value = record[index];
		if (value === null || value === undefined || value === '') continue;
		if (typeof value !== 'number') return false;
		seen = true;
	}
	return seen;
}

export interface PivotFieldContext {
	pivot: PivotTable;
	/** Date-typed source fields (never numeric measures). */
	dates?: ReadonlySet<string>;
}

const clone = (layout: PivotFieldLayout): PivotFieldLayout => structuredClone(layout);

/** A new value field; a caption already in use gets a number, as Excel's "Sum of Amount2". */
const newMeasure = (
	context: PivotFieldContext,
	layout: PivotFieldLayout,
	field: string,
): PivotValueField => {
	const aggregate: PivotAggregate = pivotFieldIsNumeric(context.pivot, field, context.dates)
		? 'sum'
		: 'count';
	const base = pivotCaption(aggregate, field, context.pivot);
	const used = new Set(layout.measures.map((measure) => measure.caption.toLowerCase()));
	let caption = base;
	for (let n = 2; used.has(caption.toLowerCase()); n++) caption = `${base}${n}`;
	return { field, aggregate, caption };
};

function finish(layout: PivotFieldLayout): PivotFieldResult {
	if (!layout.rows.length || !layout.measures.length) return { error: PIVOT_NEEDS_FIELDS };
	if (layout.measures.length < 2) {
		layout.valuesAxis = 'columns';
		layout.valuesAt = layout.rows.length;
	}
	layout.valuesAt = Math.min(Math.max(layout.valuesAt, 0), layout.rows.length);
	const used = [...layout.rows, ...layout.columns, ...(layout.filter ? [layout.filter] : [])];
	if (new Set(used).size !== used.length) return { error: DUPLICATE };
	if (layout.filter && layout.measures.some((measure) => measure.field === layout.filter))
		return { error: DUPLICATE };
	const captions = layout.measures.map((measure) => measure.caption.toLowerCase());
	if (new Set(captions).size !== captions.length) return { error: SAME_MEASURE };
	return { layout };
}

/** Takes the item out of its area (a Values entry of Rows or Columns only sets the axis). */
function detach(layout: PivotFieldLayout, item: PivotAreaItem): void {
	if (item.kind === 'measure') layout.measures.splice(item.index, 1);
	else if (item.area === 'filters') delete layout.filter;
	else if (item.kind === 'field' && item.area === 'rows') {
		const at = layout.rows.indexOf(item.field);
		layout.rows.splice(at, 1);
		if (at < layout.valuesAt) layout.valuesAt--;
	} else if (item.kind === 'field' && item.area === 'columns')
		layout.columns.splice(layout.columns.indexOf(item.field), 1);
}

/** Moves an entry of an area, or a source field (`item.index` -1, area of the target), to a spot. */
export function movePivotField(
	context: PivotFieldContext,
	layout: PivotFieldLayout,
	item: Pick<PivotAreaItem, 'area' | 'index' | 'kind' | 'field'> & { caption?: string },
	to: PivotArea,
	at = Number.MAX_SAFE_INTEGER,
): PivotFieldResult {
	if (item.kind === 'calculated') return { error: LOCKED };
	const next = clone(layout);
	if (item.kind === 'axis-values') {
		if (to !== 'rows' && to !== 'columns') return { error: VALUES_ONLY };
		next.valuesAxis = to;
		if (to === 'rows') next.valuesAt = Math.min(Math.max(at, 0), next.rows.length);
		return finish(next);
	}
	const name = item.field;
	if (item.index >= 0 && item.kind === 'field') detach(next, item as PivotAreaItem);
	if (item.kind === 'measure') {
		if (to === 'values') {
			const [moved] = next.measures.splice(item.index, 1);
			if (moved) next.measures.splice(Math.min(Math.max(at, 0), next.measures.length), 0, moved);
			return finish(next);
		}
		detach(next, item as PivotAreaItem);
	}
	// A field dragged in from the checklist or another area leaves the axis it was on.
	if (((item.index < 0 && item.kind === 'field') || item.kind === 'measure') && to !== 'values')
		for (const area of ['filters', 'rows', 'columns'] as const) {
			const at = (area === 'filters' ? [next.filter] : next[area]).indexOf(name);
			if (at >= 0) detach(next, { area, index: at, kind: 'field', field: name, caption: name });
		}
	if (to === 'filters') {
		if (next.filter && next.filter !== name) return { error: ONE_FILTER };
		next.filter = name;
	} else if (to === 'values') {
		next.measures.splice(
			Math.min(Math.max(at, 0), next.measures.length),
			0,
			newMeasure(context, next, name),
		);
	} else {
		// Rows and Columns: the Values entry of Rows shares the positions with the fields.
		const target = to === 'rows' ? next.rows : next.columns;
		const slots: (string | null)[] = [...target];
		if (to === 'rows' && next.measures.length > 1 && next.valuesAxis === 'rows')
			slots.splice(next.valuesAt, 0, null);
		slots.splice(Math.min(Math.max(at, 0), slots.length), 0, name);
		const fields = slots.filter((slot): slot is string => slot !== null);
		if (to === 'rows') {
			next.rows = fields;
			if (slots.includes(null)) next.valuesAt = slots.indexOf(null);
		} else next.columns = fields;
	}
	return finish(next);
}

/** Checks a field: numbers join Values, anything else joins Rows, as in Excel. */
export function checkPivotField(
	context: PivotFieldContext,
	layout: PivotFieldLayout,
	name: string,
): PivotFieldResult {
	const numeric = pivotFieldIsNumeric(context.pivot, name, context.dates);
	return movePivotField(
		context,
		layout,
		{ area: 'rows', index: -1, kind: 'field', field: name },
		numeric ? 'values' : 'rows',
	);
}

/** Removes a field from every area (and the date groups it carries). */
export function removePivotField(layout: PivotFieldLayout, name: string): PivotFieldResult {
	const next = clone(layout);
	const names = [name, ...derivedNames(next, name)];
	next.rows = next.rows.filter((n) => !names.includes(n));
	next.columns = next.columns.filter((n) => !names.includes(n));
	if (next.filter && names.includes(next.filter)) delete next.filter;
	next.measures = next.measures.filter((measure) => measure.field !== name);
	return finish(next);
}

/** Removes one entry of an area (a field removed from Values leaves its other entries). */
export function removePivotItem(layout: PivotFieldLayout, item: PivotAreaItem): PivotFieldResult {
	if (item.kind === 'axis-values' || item.kind === 'calculated') return { error: LOCKED };
	const next = clone(layout);
	detach(next, item);
	return finish(next);
}

/** The one `updatePivotTable` patch that turns the pivot into the layout. */
export function pivotLayoutPatch(
	pivot: PivotTable,
	layout: PivotFieldLayout,
): Omit<PivotTablePatch, 'source'> {
	const [first, ...rest] = layout.measures;
	const [row, second, ...more] = layout.rows;
	const [column, ...moreColumns] = layout.columns;
	const rowsAxis = layout.valuesAxis === 'rows' && layout.measures.length > 1;
	const filter = layout.filter
		? {
				field: layout.filter,
				...(pivot.pageFilter?.field === layout.filter && pivot.pageFilter.item !== undefined
					? { item: pivot.pageFilter.item }
					: {}),
			}
		: null;
	return {
		rowField: row ?? pivot.rowField,
		secondRowField: second ?? '',
		moreRowFields: more,
		columnField: column ?? '',
		moreColumnFields: moreColumns,
		pageFilter: filter,
		valueField: first?.field ?? pivot.valueField,
		...(first ? { valueCaption: first.caption } : {}),
		aggregate: first?.aggregate ?? pivot.aggregate,
		valueNumberFormat: first?.numberFormat ?? null,
		additionalValues: rest,
		valuesAxis: rowsAxis ? 'rows' : 'columns',
		...(rowsAxis
			? { valuesPosition: layout.valuesAt >= layout.rows.length ? 'last' : layout.valuesAt }
			: {}),
		...(JSON.stringify(layout.dateGroups) === JSON.stringify(pivot.dateGroups ?? [])
			? {}
			: { dateGroups: layout.dateGroups }),
	};
}

export const pivotLayoutsEqual = (a: PivotFieldLayout, b: PivotFieldLayout): boolean =>
	JSON.stringify(a) === JSON.stringify(b);
