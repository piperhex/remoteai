// Calculated items in the report. Excel evaluates an item's formula in each cell of the report at
// the finest level of the other row and column fields, with every item it names replaced by that
// item's sum there (zero when the item has no records in the cell), and adds those cells into
// subtotals and grand totals like any other item. Items its field hides still feed the formula,
// and while the field is on no axis the items add nothing. Measured in Excel 16 through
// `generate-excel-pivot-calculated.ps1` (`__fixtures__/excel-pivot-calc-item*.xlsx`).
import type { Value } from '../formula/values';
import { ERR } from '../formula/values';
import type { CellValue, PivotCalculatedItem, PivotTable } from '../model';
import { pivotColumnFields, pivotRowFields } from './axes';
import { compileCalculatedItem, type CalculatedItemFormula } from './calculated-item-formula';
import { pivotItemLabel, pivotValueKey } from './data';
import { evaluatePivotFormula } from './formula-fields';
import { applyPivotItemFilters, hiddenItemKeys } from './item-filters';
import { applyPivotGroups } from './groups';
import { pivotMeasureNumber, pivotMeasures, setCalculatedValue } from './measures';

const MAX_ITEMS = 255;
const MAX_OVERRIDE_TERMS = 4096;

/** What the checks read of a report. */
type ItemHost = Pick<
	PivotTable,
	| 'fields'
	| 'records'
	| 'calculatedItems'
	| 'formulaFields'
	| 'calculatedField'
	| 'fieldGroups'
	| 'dateGroups'
	| 'dateFields'
	| 'pageFilter'
	| 'condition'
	| 'moreConditions'
	| 'valueField'
	| 'aggregate'
	| 'valueCaption'
	| 'valueNumberFormat'
	| 'additionalValues'
>;

/** How an item is matched by name: its label, case-insensitively. */
const labelKey = (value: CellValue) => String(pivotItemLabel(value)).toLowerCase();

/** The names of the source items of `field` a formula may read. */
function sourceItemNames(pivot: Pick<PivotTable, 'fields' | 'records'>, field: string): string[] {
	const at = pivot.fields.indexOf(field);
	const names = new Map<string, string>();
	for (const record of pivot.records) {
		const label = String(pivotItemLabel(record[at] ?? null));
		if (!names.has(label.toLowerCase())) names.set(label.toLowerCase(), label);
	}
	return [...names.values()];
}

/** Compiles every calculated item against the source items and the other calculated items. */
export function compileCalculatedItems(
	pivot: Pick<PivotTable, 'fields' | 'records' | 'calculatedItems'>,
): (CalculatedItemFormula | null)[] {
	const items = pivot.calculatedItems ?? [];
	const names = new Map<string, string[]>();
	for (const { field, name } of items) {
		if (!names.has(field)) names.set(field, sourceItemNames(pivot, field));
		names.get(field)!.push(name);
	}
	return items.map((item) =>
		compileCalculatedItem(item.formula, item.field, names.get(item.field)!),
	);
}

export function calculatedItemFields(pivot: ItemHost): string[] {
	const grouped = new Set(pivot.fieldGroups?.map((group) => group.field));
	return pivot.fields.filter(
		(field) =>
			!pivot.dateFields?.includes(field) &&
			!grouped.has(field) &&
			pivot.pageFilter?.field !== field,
	);
}

export const supportsPivotCalculatedItems = (pivot: ItemHost): boolean =>
	calculatedItemFields(pivot).length > 0;

/**
 * Names and formula references are local to each field. With `strict` every reference must
 * exist, as when the items are entered.
 */
export function validatePivotCalculatedItems(pivot: ItemHost, strict = false): void {
	const list = pivot.calculatedItems;
	if (list === undefined) return;
	if (!Array.isArray(list) || !list.length || list.length > MAX_ITEMS)
		throw new Error('Enter a unique item name and a formula over the items of its field.');
	let terms = 0;
	for (const item of list) {
		for (const override of item?.overrides ?? []) {
			terms += 1 + override.when.length;
			if (terms > MAX_OVERRIDE_TERMS)
				throw new Error('The PivotTable result does not fit on the worksheet.');
		}
	}
	const eligible = new Set(calculatedItemFields(pivot));
	for (const field of new Set(list.map((item) => item?.field))) {
		if (!eligible.has(field))
			throw new Error('Choose an ungrouped source field for calculated items.');
		checkField(
			pivot,
			field,
			list.filter((item) => item.field === field),
			strict,
		);
	}
}

function checkField(
	pivot: ItemHost,
	field: string,
	list: PivotCalculatedItem[],
	strict: boolean,
): void {
	const source = new Set(sourceItemNames(pivot, field).map((name) => name.toLowerCase()));
	const names = list.map((item) => (typeof item?.name === 'string' ? item.name.toLowerCase() : ''));
	const compiled = compileCalculatedItems({ ...pivot, calculatedItems: list });
	const overrides = itemOverrides(pivot, list);
	if (
		new Set(names).size !== names.length ||
		list.some(
			(item, index) =>
				!item ||
				item.field !== field ||
				!item.name.trim() ||
				item.name.length > 255 ||
				source.has(names[index]!) ||
				typeof item.formula !== 'string' ||
				!compiled[index] ||
				(strict &&
					[compiled[index]!, ...overrides[index]!.map((entry) => entry.formula)].some((formula) =>
						[...formula.refs.values()].some((ref) => {
							const key = ref.toLowerCase();
							return !source.has(key) && !names.includes(key);
						}),
					)),
		)
	)
		throw new Error('Enter a unique item name and a formula over the items of its field.');
	const state = new Map<number, 'visiting' | 'done'>();
	const visit = (index: number): void => {
		if (state.get(index) === 'done') return;
		if (state.get(index) === 'visiting')
			throw new Error('A calculated item cannot refer to itself.');
		state.set(index, 'visiting');
		for (const formula of [compiled[index]!, ...overrides[index]!.map((entry) => entry.formula)])
			for (const ref of formula.refs.values()) {
				const next = names.indexOf(ref.toLowerCase());
				if (next >= 0) visit(next);
			}
		state.set(index, 'done');
	};
	list.forEach((_item, index) => visit(index));
}

/** Resolve typed cache values once, before walking report intersections. */
function itemOverrides(
	pivot: Pick<PivotTable, 'fields' | 'records'>,
	items: PivotCalculatedItem[],
) {
	const byField = new Map<number, Set<string>>();
	const field = items[0]!.field;
	const names = items.some((item) => item.overrides?.length)
		? [...sourceItemNames(pivot, field), ...items.map((item) => item.name)]
		: [];
	const invalid = () =>
		new Error('Enter a unique item name and a formula over the items of its field.');
	return items.map((item) => {
		const areas = new Set<string>();
		return (item.overrides ?? []).map(({ when, formula }) => {
			const compiled = compileCalculatedItem(formula, field, names);
			if (!compiled || !when.length || when.length >= pivot.fields.length) throw invalid();
			const tests = when
				.map((rule) => {
					const index = pivot.fields.indexOf(rule.field);
					if (index < 0 || rule.field === field) throw invalid();
					if (!byField.has(index))
						byField.set(
							index,
							new Set(pivot.records.map((row) => pivotValueKey(row[index] ?? null))),
						);
					const key = pivotValueKey(rule.item);
					if (!byField.get(index)!.has(key))
						throw new Error('The source no longer contains a calculated item field.');
					return { index, key };
				})
				.sort((a, b) => a.index - b.index);
			const id = JSON.stringify(tests);
			if (areas.has(id) || new Set(tests.map((test) => test.index)).size !== tests.length)
				throw invalid();
			areas.add(id);
			return { tests, formula: compiled };
		});
	});
}

/**
 * The items with their formulas written as Excel stores them (`Region[East]` for a typed `East`);
 * a formula that does not compile is kept for the checks to refuse.
 */
export function canonicalCalculatedItems(
	pivot: Pick<PivotTable, 'fields' | 'records' | 'calculatedItems'>,
): PivotCalculatedItem[] {
	const compiled = compileCalculatedItems(pivot);
	return (pivot.calculatedItems ?? []).map((item, index) => ({
		...item,
		field: item.field,
		name: typeof item.name === 'string' ? item.name.trim() : item.name,
		formula: compiled[index]?.canonical ?? item.formula,
	}));
}

/** Restrict source rows first. For each active field, synthesize calculated items at
 * the intersections of the other axes, including calculated items from earlier fields.
 * Keep hidden inputs until their formulas have been evaluated. */
export function applyCalculatedItems(pivot: PivotTable, cache: PivotTable = pivot): PivotTable {
	const axes = new Set([...pivotRowFields(pivot), ...pivotColumnFields(pivot)]);
	const fields = new Set(
		(pivot.calculatedItems ?? []).map((item) => item.field).filter((f) => axes.has(f)),
	);
	if (!fields.size) return applyPivotGroups(applyPivotItemFilters(pivot));
	const filtered = applyPivotItemFilters({
		...pivot,
		itemFilters: (pivot.itemFilters ?? []).filter((entry) => !fields.has(entry.field)),
	});
	let projected = applyPivotGroups({ ...pivot, records: filtered.records });
	for (const field of fields) {
		const items = pivot.calculatedItems!.filter((item) => item.field === field);
		projected = addItems(projected, cache, field, items);
	}
	return projected;
}

function addItems(
	pivot: PivotTable,
	cache: PivotTable,
	field: string,
	items: PivotCalculatedItem[],
): PivotTable {
	const at = pivot.fields.indexOf(field);
	const selected = pivot.pageFilter;
	const page = selected && selected.item !== undefined ? [selected.field] : [];
	const others = [...pivotRowFields(pivot), ...pivotColumnFields(pivot), ...page]
		.filter((name) => name !== field)
		.map((name) => pivot.fields.indexOf(name));
	const base = pivot.records;
	const combos = new Map<string, { values: CellValue[]; items: Map<string, CellValue[][]> }>();
	for (const record of base) {
		const key = JSON.stringify(others.map((index) => pivotValueKey(record[index] ?? null)));
		let combo = combos.get(key);
		if (!combo) {
			combo = { values: others.map((index) => record[index] ?? null), items: new Map() };
			combos.set(key, combo);
		}
		const label = labelKey(record[at] ?? null);
		const list = combo.items.get(label);
		if (list) list.push(record);
		else combo.items.set(label, [record]);
	}
	const source = new Set(cache.records.map((record) => labelKey(record[at] ?? null)));
	const names = items.map((item) => item.name.toLowerCase());
	const compiled = compileCalculatedItems({ ...cache, calculatedItems: items });
	const overrides = itemOverrides(cache, items);
	const positions = new Map(others.map((fieldIndex, position) => [fieldIndex, position]));
	const measures = pivotMeasures(pivot);
	const size = combos.size * items.length;
	const terms = overrides.reduce(
		(sum, entries) => sum + entries.reduce((count, entry) => count + entry.tests.length, 0),
		0,
	);
	if (
		combos.size * terms > 2_000_000 ||
		size * (pivot.fields.length + measures.length) > 1_000_000 ||
		(base.length + size) * pivot.fields.length > 2_000_000
	)
		throw new Error('The PivotTable result does not fit on the worksheet.');
	const hidden = hiddenItemKeys(pivot, field);
	const extra: CellValue[][] = [];
	for (const combo of combos.values()) {
		const formulas = compiled.map((fallback, index) => {
			let result = fallback;
			let specificity = 0;
			for (const entry of overrides[index]!) {
				if (entry.tests.length < specificity) continue;
				if (
					!entry.tests.every((test) => {
						const position = positions.get(test.index);
						return (
							position !== undefined && pivotValueKey(combo.values[position] ?? null) === test.key
						);
					})
				)
					continue;
				specificity = entry.tests.length;
				result = entry.formula;
			}
			return result;
		});
		const records = items.map((item) => {
			const record = Array<CellValue>(pivot.fields.length).fill(null);
			others.forEach((index, k) => (record[index] = combo.values[k]!));
			record[at] = item.name;
			return record;
		});
		for (const measure of measures) {
			const memo = new Map<number, CellValue>();
			const value = (index: number, depth: number): CellValue => {
				const known = memo.get(index);
				if (known !== undefined) return known;
				const formula = formulas[index];
				if (!formula || depth > 64) return ERR.REF as CellValue;
				const scope = new Map<string, Value>();
				for (const [name, ref] of formula.refs) {
					const key = ref.toLowerCase();
					const other = names.indexOf(key);
					const total =
						other >= 0
							? value(other, depth + 1)
							: source.has(key)
								? (pivotMeasureNumber(pivot, combo.items.get(key) ?? [], measure) ?? 0)
								: (ERR.REF as CellValue);
					scope.set(name, total as Value);
				}
				const result = evaluatePivotFormula(formula.ast, scope);
				memo.set(index, result);
				return result;
			};
			records.forEach((record, index) => setCalculatedValue(record, measure, value(index, 0)));
		}
		for (const record of records)
			if (!hidden.has(pivotValueKey(record[at] ?? null))) extra.push(record);
	}
	const visible = hidden.size
		? base.filter((row) => !hidden.has(pivotValueKey(row[at] ?? null)))
		: base;
	return { ...pivot, records: [...visible, ...extra] };
}
