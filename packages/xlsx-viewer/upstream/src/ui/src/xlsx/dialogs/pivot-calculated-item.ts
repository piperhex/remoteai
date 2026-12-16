import {
	calculatedItemFields,
	calculatedItemReference,
	pivotColumnFields,
	pivotFilterItems,
	pivotPageItemLabel,
	pivotPageItems,
	pivotRowFields,
	type PivotCalculatedItem,
} from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { selectedPivot } from '../commands/pivots';
import { assertPivotEditingAvailable } from '../commands/pivot-availability';
import { el, field, select, text, textInput } from './fields';
import { button, showDialog } from './frame';

/**
 * Insert Calculated Item (PivotTable Analyze > Fields, Items & Sets > Calculated Item): a named
 * item of a row or column field computed from that field's other items.
 */
export async function openCalculatedItem(ctx: EditorContext): Promise<void> {
	const selected = selectedPivot(ctx);
	if (!selected) return;
	const { t, pivot } = selected;
	const existing: PivotCalculatedItem[] = pivot.calculatedItems ?? [];
	const axes = [...pivotRowFields(pivot), ...pivotColumnFields(pivot)];
	const eligible = new Set(calculatedItemFields(pivot));
	const choices = [
		...new Set([
			...existing.map((item) => item.field),
			...axes.filter((field) => eligible.has(field)),
		]),
	];
	const fields = select(
		ctx,
		choices.map((name) => [name, name]),
		choices[0],
		true,
	);
	const name = textInput(ctx, existing[0]?.name ?? '');
	name.maxLength = 255;
	const names = el(ctx, 'datalist');
	names.id = `xve-calc-items-${Math.random().toString(36).slice(2)}`;
	name.setAttribute('list', names.id);
	const formula = textInput(ctx, existing[0] ? `=${existing[0].formula}` : '=');
	formula.maxLength = 8192;
	const items = select(ctx, [], undefined, true);
	const scope = select(ctx, [], undefined, true);
	const region = el(ctx, 'div');
	const named = () =>
		existing.find(
			(entry) =>
				entry.field === fields.value &&
				entry.name.toLowerCase() === name.value.trim().toLowerCase(),
		);
	type Area = NonNullable<PivotCalculatedItem['overrides']>[number]['when'];
	let readArea = (): Area => [];
	const chooseFormula = () => {
		const current = named();
		region.replaceChildren();
		readArea = () => [];
		if (!current) return;
		if (scope.value !== 'new') {
			const entry = scope.value ? current.overrides?.[Number(scope.value)] : undefined;
			formula.value = `=${entry?.formula ?? current.formula}`;
			return;
		}
		const picks: (() => Area)[] = [];
		for (const axis of axes) {
			if (axis === current.field || !eligible.has(axis)) continue;
			const source = { ...pivot };
			delete source.calculatedItems;
			const values = pivotFilterItems(source, axis);
			if (!values?.length) continue;
			const input = select(
				ctx,
				[
					['', ctx.t('(All)')],
					...values.map((value, i) => [String(i), String(pivotPageItemLabel(value))] as const),
				],
				'',
				true,
			);
			const row = el(ctx, 'label');
			row.append(axis, input);
			region.append(row);
			picks.push(() => (input.value ? [{ field: axis, item: values[Number(input.value)]! }] : []));
		}
		readArea = () => picks.flatMap((pick) => pick());
		formula.value = `=${current.formula}`;
	};
	const showAreas = () => {
		const current = named();
		scope.replaceChildren();
		const add = (label: string, value: string) => {
			const option = el(ctx, 'option');
			option.value = value;
			option.textContent = label;
			scope.append(option);
		};
		add(ctx.t('Default formula'), '');
		for (const [i, entry] of (current?.overrides ?? []).entries())
			add(
				entry.when.map((rule) => `${rule.field} = ${pivotPageItemLabel(rule.item)}`).join(', '),
				String(i),
			);
		if (current && axes.some((axis) => axis !== current.field && eligible.has(axis)))
			add(ctx.t('New intersection'), 'new');
		scope.disabled = scope.options.length <= 1;
		chooseFormula();
	};
	scope.addEventListener('change', chooseFormula);
	const fillItems = () => {
		const local = existing.filter((entry) => entry.field === fields.value);
		name.value = local[0]?.name ?? '';
		formula.value = local[0] ? `=${local[0].formula}` : '=';
		names.replaceChildren();
		for (const entry of local) {
			const option = el(ctx, 'option');
			option.value = entry.name;
			names.append(option);
		}
		items.replaceChildren();
		for (const item of pivotPageItems(pivot, fields.value)) {
			const option = el(ctx, 'option');
			option.value = option.textContent = String(pivotPageItemLabel(item));
			items.append(option);
		}
		showAreas();
	};
	fillItems();
	fields.addEventListener('change', fillItems);
	const insert = button(ctx, 'Insert Item');
	insert.addEventListener('click', () => {
		if (!items.value) return;
		const at = formula.selectionStart ?? formula.value.length;
		const end = formula.selectionEnd ?? at;
		formula.setRangeText(calculatedItemReference(fields.value, items.value), at, end, 'end');
		formula.focus();
	});
	// Naming an existing item shows its formula as soon as the name matches.
	name.addEventListener('input', showAreas);
	await showDialog(ctx, {
		name: 'pivot-calculated-item',
		heading: 'Insert Calculated Item',
		body: [
			names,
			field(ctx, 'Field:', fields),
			field(ctx, 'Name:', name),
			field(ctx, 'Formula scope:', scope),
			region,
			field(ctx, 'Formula:', formula),
			field(ctx, 'Items:', items),
			insert,
			text(
				ctx,
				'Clear an override to use the default formula. Clear the default to delete the item.',
			),
		],
		opened: () => name.focus(),
		submit: () => {
			assertPivotEditingAvailable(ctx);
			const label = name.value.trim();
			const body = formula.value.trim().replace(/^=/, '').trim();
			const matches = (item: PivotCalculatedItem) =>
				item.field === fields.value && item.name.toLowerCase() === label.toLowerCase();
			const known = named();
			if (!label || !fields.value || (!body && !known))
				throw new Error('Enter a unique item name and a formula over the items of its field.');
			if (scope.value && known) {
				const overrides = [...(known.overrides ?? [])];
				if (scope.value === 'new') {
					const when = readArea();
					if (!when.length || !body)
						throw new Error('Choose at least one item and enter a formula.');
					overrides.push({ when, formula: body });
				} else if (body) {
					const at = Number(scope.value);
					overrides[at] = { ...overrides[at]!, formula: body };
				} else overrides.splice(Number(scope.value), 1);
				const next = { ...known };
				if (overrides.length) next.overrides = overrides;
				else delete next.overrides;
				const calculatedItems = existing.map((entry) => (entry === known ? next : entry));
				t.session.updatePivotTable(t.sheet, pivot.name, { calculatedItems });
				return true;
			}
			const entry = { ...known, field: fields.value, name: label, formula: body };
			const calculatedItems = body
				? known
					? existing.map((item) => (matches(item) ? entry : item))
					: [...existing, entry]
				: existing.filter((item) => !matches(item));
			t.session.updatePivotTable(t.sheet, pivot.name, { calculatedItems });
			return true;
		},
	});
}
