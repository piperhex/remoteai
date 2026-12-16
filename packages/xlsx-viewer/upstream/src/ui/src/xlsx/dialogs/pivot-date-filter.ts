// The Date Filters of a PivotTable date field (Excel's field menu): comparisons with one or two
// dates, the periods relative to today and All Dates in the Period, with the Whole Days box.
import {
	PIVOT_DATE_CALENDAR,
	PIVOT_DATE_COMPARISONS,
	PIVOT_DATE_RELATIVE,
	formatValue,
	isDateCondition,
	parseCellInput,
	pivotDateFilterField,
	pivotDateFormat,
	pivotFieldCondition,
	type PivotCondition,
	type PivotTable,
} from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { checkbox, field, select, textInput } from './fields';

const COMPARISON_LABELS: Record<string, string> = {
	dateEqual: 'Equals...',
	dateNotEqual: 'Does Not Equal...',
	dateOlderThan: 'Before...',
	dateOlderThanOrEqual: 'Before Or Equal To...',
	dateNewerThan: 'After...',
	dateNewerThanOrEqual: 'After Or Equal To...',
	dateBetween: 'Between...',
	dateNotBetween: 'Not Between...',
};
const RELATIVE_LABELS: Record<string, string> = {
	tomorrow: 'Tomorrow',
	today: 'Today',
	yesterday: 'Yesterday',
	nextWeek: 'Next Week',
	thisWeek: 'This Week',
	lastWeek: 'Last Week',
	nextMonth: 'Next Month',
	thisMonth: 'This Month',
	lastMonth: 'Last Month',
	nextQuarter: 'Next Quarter',
	thisQuarter: 'This Quarter',
	lastQuarter: 'Last Quarter',
	nextYear: 'Next Year',
	thisYear: 'This Year',
	lastYear: 'Last Year',
	yearToDate: 'Year to Date',
};
const MONTHS = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December',
];
const calendarLabel = (kind: string) =>
	kind.startsWith('Q') ? `Quarter ${kind.slice(1)}` : MONTHS[Number(kind.slice(1)) - 1]!;

/** The choices in Excel's order: none, the comparisons, the relative periods, the calendar. */
export const DATE_FILTER_CHOICES: readonly (readonly [string, string])[] = [
	['', '(None)'],
	...PIVOT_DATE_COMPARISONS.map((kind) => [kind, COMPARISON_LABELS[kind]!] as const),
	...PIVOT_DATE_RELATIVE.map((kind) => [kind, RELATIVE_LABELS[kind]!] as const),
	...PIVOT_DATE_CALENDAR.map((kind) => [kind, calendarLabel(kind)] as const),
];

export interface DateFilterSection {
	/** The rows the dialog shows under the field choice. */
	nodes: HTMLElement[];
	/** Shows the section for an axis field (hidden when it has no dates) with its filter. */
	show(field: string): void;
	/** The patch target and the filter to set, or undefined when the field takes no date filter. */
	read(): { field: string; condition: PivotCondition | null } | undefined;
}

/** The Date Filters rows of the Filter PivotTable Field dialog. */
export function dateFilterSection(ctx: EditorContext, pivot: PivotTable): DateFilterSection {
	const date1904 = ctx.session()?.workbook.date1904 ?? false;
	const kind = select(ctx, DATE_FILTER_CHOICES, '');
	const value = textInput(ctx, '');
	const value2 = textInput(ctx, '');
	const whole = checkbox(ctx, 'Whole Days', true);
	const kindRow = field(ctx, 'Date Filters', kind);
	const valueRow = field(ctx, 'Value:', value);
	const value2Row = field(ctx, 'And:', value2);
	let target: string | undefined;
	// The dates show in the field's own format, as the items do.
	const show = (date: number | undefined) =>
		date === undefined || target === undefined
			? ''
			: formatValue(date, pivotDateFormat(pivot, target), { date1904 }).text;
	const sync = () => {
		const choice = kind.value;
		const comparison = (PIVOT_DATE_COMPARISONS as readonly string[]).includes(choice);
		kindRow.hidden = target === undefined;
		valueRow.hidden = target === undefined || !comparison;
		value2Row.hidden = valueRow.hidden || !choice.endsWith('Between');
		whole.wrapper.hidden = valueRow.hidden;
	};
	kind.addEventListener('change', sync);
	const parse = (input: HTMLInputElement): number => {
		const parsed = parseCellInput(input.value.trim(), { date1904 }).value;
		if (typeof parsed !== 'number' || !Number.isFinite(parsed))
			throw new Error('Enter valid dates for the date filter.');
		return parsed;
	};
	return {
		nodes: [kindRow, valueRow, value2Row, whole.wrapper],
		show(name) {
			target = pivotDateFilterField(pivot, name);
			const current = target ? pivotFieldCondition(pivot, target) : undefined;
			const dated = current && isDateCondition(current) ? current : undefined;
			kind.value = dated?.kind ?? '';
			const compared =
				dated && (PIVOT_DATE_COMPARISONS as readonly string[]).includes(dated.kind)
					? (dated as Extract<PivotCondition, { wholeDay?: boolean }>)
					: undefined;
			value.value = compared ? show(compared.value) : '';
			value2.value = compared ? show(compared.value2) : '';
			whole.input.checked = compared ? !!compared.wholeDay : true;
			sync();
		},
		read() {
			if (target === undefined) return undefined;
			const choice = kind.value;
			const existing = pivotFieldCondition(pivot, target);
			if (!choice && existing && !isDateCondition(existing)) return undefined;
			if (!choice) return { field: target, condition: null };
			if (!(PIVOT_DATE_COMPARISONS as readonly string[]).includes(choice))
				return { field: target, condition: { kind: choice } as PivotCondition };
			const between = choice.endsWith('Between');
			const wholeDay = whole.input.checked;
			const low = parse(value);
			const high = between ? parse(value2) : undefined;
			return {
				field: target,
				condition: {
					kind: choice,
					value: wholeDay ? Math.floor(low) : low,
					...(high !== undefined ? { value2: wholeDay ? Math.floor(high) : high } : {}),
					...(wholeDay ? { wholeDay: true } : {}),
				} as PivotCondition,
			};
		},
	};
}
