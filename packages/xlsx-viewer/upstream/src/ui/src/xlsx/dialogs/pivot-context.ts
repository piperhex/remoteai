import {
	formatAddress,
	isDateCondition,
	parseAddress,
	pivotConditionPatch,
	pivotFieldCondition,
	pivotFilterConnections,
	pivotFormulaReference,
	pivotRowFields,
	type PivotCondition,
	type PivotValueConditionKind,
	type PivotFormulaField,
	type PivotTablePatch,
} from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { selectedPivot } from '../commands/pivots';
import { assertPivotEditingAvailable } from '../commands/pivot-availability';
import { checkbox, el, field, select, text, textInput } from './fields';
import { button, showDialog } from './frame';

export async function openPivotInput(
	ctx: EditorContext,
	kind: 'name' | 'source' | 'move',
): Promise<void> {
	const selected = selectedPivot(ctx);
	if (!selected) return;
	const { t, pivot } = selected;
	const [heading, label, original]: readonly [string, string, string] =
		kind === 'name'
			? ['PivotTable Name', 'PivotTable Name', pivot.name]
			: kind === 'source'
				? ['Change Data Source', 'Source Range:', pivot.source]
				: ['Move PivotTable', 'Destination Cell:', formatAddress(pivot.location.start)];
	const input = textInput(ctx, original);
	input.maxLength = kind === 'source' ? 512 : 255;
	await showDialog(ctx, {
		name: `pivot-${kind}`,
		heading,
		body: field(ctx, label, input),
		opened: () => {
			input.focus();
			input.select();
		},
		submit: () => {
			assertPivotEditingAvailable(ctx);
			const value = input.value.trim();
			if (value === original) return true;
			if (kind === 'source') {
				t.session.refreshPivotTable(t.sheet, pivot.name, { source: value });
				return true;
			}
			let patch: Omit<PivotTablePatch, 'source'>;
			if (kind === 'move') {
				const destination = parseAddress(value.replaceAll('$', ''));
				if (!destination) throw new Error('The reference is not valid.');
				patch = { destination };
			} else patch = { [kind]: value };
			t.session.updatePivotTable(t.sheet, pivot.name, patch);
			if (patch.destination)
				ctx.selection.set({
					active: patch.destination,
					anchor: patch.destination,
					ranges: [{ start: patch.destination, end: patch.destination }],
				});
			return true;
		},
	});
}

/** The filter choices of the dialog: label tests, value tests and the Top 10 directions. */
const CONDITION_CHOICES: readonly (readonly [string, string])[] = [
	['', '(None)'],
	['captionEqual', 'Label Equals'],
	['captionNotEqual', 'Label Does Not Equal'],
	['captionBeginsWith', 'Label Begins With'],
	['captionNotBeginsWith', 'Label Does Not Begin With'],
	['captionEndsWith', 'Label Ends With'],
	['captionNotEndsWith', 'Label Does Not End With'],
	['captionContains', 'Label Contains'],
	['captionNotContains', 'Label Does Not Contain'],
	['captionGreaterThan', 'Label Greater Than'],
	['captionGreaterThanOrEqual', 'Label Greater Than Or Equal To'],
	['captionLessThan', 'Label Less Than'],
	['captionLessThanOrEqual', 'Label Less Than Or Equal To'],
	['captionBetween', 'Label Between'],
	['captionNotBetween', 'Label Not Between'],
	['valueEqual', 'Value Equals'],
	['valueNotEqual', 'Value Does Not Equal'],
	['valueGreaterThan', 'Value Greater Than'],
	['valueGreaterThanOrEqual', 'Value Greater Than Or Equal To'],
	['valueLessThan', 'Value Less Than'],
	['valueLessThanOrEqual', 'Value Less Than Or Equal To'],
	['valueBetween', 'Value Between'],
	['valueNotBetween', 'Value Not Between'],
	['top:count', 'Top Items'],
	['top:percent', 'Top Percent'],
	['top:sum', 'Top Sum'],
	['bottom:count', 'Bottom Items'],
	['bottom:percent', 'Bottom Percent'],
	['bottom:sum', 'Bottom Sum'],
];

const choiceOf = (c: PivotCondition | undefined): string =>
	!c
		? ''
		: c.kind === 'count' || c.kind === 'percent' || c.kind === 'sum'
			? `${c.bottom ? 'bottom' : 'top'}:${c.kind}`
			: c.kind;

export async function openPivotCondition(ctx: EditorContext): Promise<void> {
	const selected = selectedPivot(ctx);
	if (!selected) return;
	const { t, pivot } = selected;
	const rows = pivotRowFields(pivot);
	const target = select(
		ctx,
		rows.map((name) => [name, name]),
		rows[0],
		true,
	);
	const kind = select(ctx, CONDITION_CHOICES, '');
	const measures = [
		pivot.valueCaption,
		...(pivot.additionalValues ?? []).map(({ caption }) => caption),
	];
	const measure = select(
		ctx,
		measures.map((name, index) => [String(index), name]),
		'0',
		true,
	);
	const value = textInput(ctx, '');
	value.maxLength = 255;
	const value2 = textInput(ctx, '');
	value2.maxLength = 255;
	const measureField = field(ctx, 'Value Field:', measure);
	const valueField = field(ctx, 'Value:', value);
	const value2Field = field(ctx, 'And:', value2);
	const sync = () => {
		const choice = kind.value;
		measureField.hidden = !choice || choice.startsWith('caption');
		valueField.hidden = !choice;
		value2Field.hidden = !choice.endsWith('Between');
	};
	const load = () => {
		const active = pivotFieldCondition(pivot, target.value);
		const current = active && !isDateCondition(active) ? active : undefined;
		kind.value = choiceOf(current);
		measure.value = String(current && 'measure' in current ? current.measure : 0);
		value.value = current ? String(current.value) : '';
		value2.value =
			current && 'value2' in current && current.value2 !== undefined ? String(current.value2) : '';
		sync();
	};
	kind.addEventListener('change', sync);
	target.addEventListener('change', load);
	load();
	await showDialog(ctx, {
		name: 'pivot-condition',
		heading: 'Label and Value Filters',
		body: [
			field(ctx, 'Field:', target),
			field(ctx, 'Filter:', kind),
			measureField,
			valueField,
			value2Field,
		],
		opened: () => kind.focus(),
		submit: () => {
			assertPivotEditingAvailable(ctx);
			const choice = kind.value;
			const existing = pivotFieldCondition(pivot, target.value);
			if (!choice && existing && isDateCondition(existing)) return;
			const between = choice.endsWith('Between');
			let condition: PivotCondition | null = null;
			if (choice.startsWith('caption')) {
				condition = {
					kind: choice as Extract<PivotCondition, { value: string }>['kind'],
					value: value.value,
					...(between ? { value2: value2.value } : {}),
				};
			} else if (choice) {
				const number = Number(value.value);
				const high = Number(value2.value);
				if (
					!value.value.trim() ||
					!Number.isFinite(number) ||
					(between && (!value2.value.trim() || !Number.isFinite(high)))
				)
					throw new Error('Choose a measure and enter a finite filter value.');
				const index = Number(measure.value);
				const [direction, top] = choice.split(':');
				condition = top
					? {
							kind: top as 'count' | 'percent' | 'sum',
							measure: index,
							value: number,
							...(direction === 'bottom' ? { bottom: true } : {}),
						}
					: {
							kind: choice as PivotValueConditionKind,
							measure: index,
							value: number,
							...(between ? { value2: high } : {}),
						};
			}
			t.session.updatePivotTable(
				t.sheet,
				pivot.name,
				pivotConditionPatch(pivot, target.value, condition),
			);
			return true;
		},
	});
}

export async function openPivotConnections(ctx: EditorContext): Promise<void> {
	const selected = selectedPivot(ctx);
	if (!selected) return;
	const { t, pivot } = selected;
	const book = t.workbook.slicers;
	if (!book) return;
	const ids = t.workbook.sheets.map((sheet) => sheet.sheetId);
	const list = el(ctx, 'div', 'xve-checklist');
	list.setAttribute('role', 'group');
	list.setAttribute('aria-label', ctx.t('Filter Connections'));
	const boxes = pivotFilterConnections(t.workbook, t.sheet, pivot.name).map((entry) => {
		const box = checkbox(ctx, entry.label, entry.connected);
		box.wrapper.querySelector('span')!.textContent = entry.label;
		box.input.setAttribute('aria-label', entry.label);
		// A cache must always retain at least one report.
		box.input.disabled = entry.connected && !entry.others.length;
		list.append(box.wrapper);
		return { entry, input: box.input };
	});
	await showDialog(ctx, {
		name: 'pivot-connections',
		heading: 'Filter Connections',
		body: list,
		opened: () => boxes.find(({ input }) => !input.disabled)?.input.focus(),
		submit: () => {
			assertPivotEditingAvailable(ctx);
			const current = selectedPivot(ctx);
			if (
				current?.pivot !== pivot ||
				current.t.session !== t.session ||
				current.t.workbook.slicers !== book ||
				current.t.workbook.sheets.length !== ids.length ||
				ids.some((id, i) => current.t.workbook.sheets[i]?.sheetId !== id)
			)
				throw new Error('The workbook changed. Reopen Report Connections.');
			t.session.batch('Filter Connections', () => {
				for (const { entry, input } of boxes) {
					if (entry.connected === input.checked) continue;
					const refs = [...entry.others];
					if (input.checked) refs.push({ sheet: t.sheet, name: pivot.name });
					t.session.setSlicerConnections(entry.cache, refs);
				}
			});
			return true;
		},
	});
}

export async function openCalculatedField(ctx: EditorContext): Promise<void> {
	const selected = selectedPivot(ctx);
	if (!selected) return;
	const { t, pivot } = selected;
	// The multiplier form an older editor wrote becomes a formula like any other.
	const legacy = pivot.calculatedField;
	const existing: PivotFormulaField[] = [
		...(legacy ? [{ name: legacy.name, formula: `${legacy.field}*${legacy.factor}` }] : []),
		...(pivot.formulaFields ?? []),
	];
	const name = textInput(ctx, existing[0]?.name ?? '');
	name.maxLength = 255;
	const names = el(ctx, 'datalist');
	names.id = `xve-calc-names-${Math.random().toString(36).slice(2)}`;
	for (const entry of existing) {
		const option = el(ctx, 'option');
		option.value = entry.name;
		names.append(option);
	}
	name.setAttribute('list', names.id);
	const formula = textInput(ctx, existing[0] ? `=${existing[0].formula}` : '=');
	formula.maxLength = 8192;
	const fields = select(
		ctx,
		[...pivot.fields, ...existing.map((entry) => entry.name)].map((field) => [field, field]),
		pivot.fields[0],
		true,
	);
	const insert = button(ctx, 'Insert Field');
	insert.addEventListener('click', () => {
		const at = formula.selectionStart ?? formula.value.length;
		const end = formula.selectionEnd ?? at;
		const text = pivotFormulaReference(fields.value);
		formula.setRangeText(text, at, end, 'end');
		formula.focus();
	});
	name.addEventListener('change', () => {
		const match = existing.find((entry) => entry.name === name.value.trim());
		if (match) formula.value = `=${match.formula}`;
	});
	await showDialog(ctx, {
		name: 'pivot-calculated-field',
		heading: 'Calculated Field',
		body: [
			names,
			field(ctx, 'Name:', name),
			field(ctx, 'Formula:', formula),
			field(ctx, 'Fields:', fields),
			insert,
			text(ctx, 'Clear the formula to delete the calculated field.'),
		],
		opened: () => name.focus(),
		submit: () => {
			assertPivotEditingAvailable(ctx);
			const label = name.value.trim();
			const body = formula.value.trim().replace(/^=/, '').trim();
			const known = existing.some((entry) => entry.name === label);
			if (!label || (!body && !known))
				throw new Error('Enter a unique name and a formula over the PivotTable fields.');
			const formulaFields = body
				? known
					? existing.map((entry) => (entry.name === label ? { name: label, formula: body } : entry))
					: [...existing, { name: label, formula: body }]
				: existing.filter((entry) => entry.name !== label);
			const shown = new Set(pivot.additionalValues?.map((value) => value.field));
			const additionalValues = [
				...(pivot.additionalValues ?? []),
				...(legacy && !shown.has(legacy.name)
					? [{ field: legacy.name, caption: legacy.caption }]
					: []),
				...(body && !known ? [{ field: label }] : []),
			];
			t.session.updatePivotTable(t.sheet, pivot.name, {
				formulaFields,
				additionalValues,
				...(legacy ? { calculatedField: null } : {}),
			});
			return true;
		},
	});
}
