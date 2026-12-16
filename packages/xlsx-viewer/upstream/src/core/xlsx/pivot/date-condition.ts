import {
	localDateToSerial,
	monthStartSerial,
	serialToYmd,
	weekdayOf,
} from '../formula/date-serial';
import { dateGroupFieldName, dateGroupUnits } from './date-groups';
import type {
	PivotCondition,
	PivotDateComparisonKind,
	PivotDatePeriodKind,
	PivotTable,
} from '../model';

/**
 * Date filters (Excel's Date Filters menu, `pivotFilter/@type`, ECMA-376 Part 1, 18.18.72). They
 * test each record's date, so unlike label and value filters they apply to a date field on the
 * rows or columns, or to the date field whose groups (`Years (Date)`) are on them.
 */
export const PIVOT_DATE_COMPARISONS: readonly PivotDateComparisonKind[] = [
	'dateEqual',
	'dateNotEqual',
	'dateOlderThan',
	'dateOlderThanOrEqual',
	'dateNewerThan',
	'dateNewerThanOrEqual',
	'dateBetween',
	'dateNotBetween',
];
/** The periods relative to the day of the refresh, in Excel's menu order. */
export const PIVOT_DATE_RELATIVE: readonly PivotDatePeriodKind[] = [
	'tomorrow',
	'today',
	'yesterday',
	'nextWeek',
	'thisWeek',
	'lastWeek',
	'nextMonth',
	'thisMonth',
	'lastMonth',
	'nextQuarter',
	'thisQuarter',
	'lastQuarter',
	'nextYear',
	'thisYear',
	'lastYear',
	'yearToDate',
];
/** All Dates in the Period: the quarters and months of any year. */
export const PIVOT_DATE_CALENDAR: readonly PivotDatePeriodKind[] = [
	'Q1',
	'Q2',
	'Q3',
	'Q4',
	'M1',
	'M2',
	'M3',
	'M4',
	'M5',
	'M6',
	'M7',
	'M8',
	'M9',
	'M10',
	'M11',
	'M12',
];
export const PIVOT_DATE_PERIODS: readonly PivotDatePeriodKind[] = [
	...PIVOT_DATE_RELATIVE,
	...PIVOT_DATE_CALENDAR,
];

type ComparisonCondition = Extract<PivotCondition, { kind: PivotDateComparisonKind }>;
type PeriodCondition = Extract<PivotCondition, { kind: PivotDatePeriodKind }>;
export type PivotDateCondition = ComparisonCondition | PeriodCondition;

export const isDateComparison = (c: PivotCondition): c is ComparisonCondition =>
	(PIVOT_DATE_COMPARISONS as readonly string[]).includes(c.kind);
export const isDatePeriod = (c: PivotCondition): c is PeriodCondition =>
	(PIVOT_DATE_PERIODS as readonly string[]).includes(c.kind);
export const isDateCondition = (c: PivotCondition): c is PivotDateCondition =>
	isDateComparison(c) || isDatePeriod(c);
/** Whether a period moves with the day of the refresh (`thisMonth`, not `M3`). */
export const isRelativePeriod = (kind: string): boolean =>
	(PIVOT_DATE_RELATIVE as readonly string[]).includes(kind);

/** Today's serial (the whole day) of a clock reading in local time. */
export const pivotToday = (now: Date, date1904: boolean): number =>
	Math.floor(localDateToSerial(now, date1904));

/**
 * The dates a relative period keeps on the day `today`: from `start` up to, not including, `end`
 * (Excel saves them as `dynamicFilter/@val` and `@maxVal`). Weeks start on Sunday.
 */
export function pivotPeriodRange(
	kind: PivotDatePeriodKind,
	today: number,
	date1904: boolean,
): { start: number; end: number } | undefined {
	const t = Math.floor(today);
	const days = (start: number, length: number) => ({ start, end: start + length });
	const { year, month } = serialToYmd(t, date1904);
	const months = (from: number, count: number) => ({
		start: monthStartSerial(year, from, date1904),
		end: monthStartSerial(year, from + count, date1904),
	});
	const week = t - weekdayOf(t, date1904);
	const quarter = Math.floor((month - 1) / 3) * 3;
	switch (kind) {
		case 'tomorrow':
			return days(t + 1, 1);
		case 'today':
			return days(t, 1);
		case 'yesterday':
			return days(t - 1, 1);
		case 'nextWeek':
			return days(week + 7, 7);
		case 'thisWeek':
			return days(week, 7);
		case 'lastWeek':
			return days(week - 7, 7);
		case 'nextMonth':
			return months(month, 1);
		case 'thisMonth':
			return months(month - 1, 1);
		case 'lastMonth':
			return months(month - 2, 1);
		case 'nextQuarter':
			return months(quarter + 3, 3);
		case 'thisQuarter':
			return months(quarter, 3);
		case 'lastQuarter':
			return months(quarter - 3, 3);
		case 'nextYear':
			return months(12, 12);
		case 'thisYear':
			return months(0, 12);
		case 'lastYear':
			return months(-12, 12);
		case 'yearToDate':
			return { start: monthStartSerial(year, 0, date1904), end: t + 1 };
		default:
			return undefined;
	}
}

/**
 * Whether a date passes a date filter. A relative period uses the range it was last evaluated
 * for (`value` to `value2`); comparisons use the exact date and time unless `wholeDay` asks for
 * whole days (Excel's Whole Days box). Excel's files were measured with whole-day dates only.
 */
export function dateConditionMatches(
	c: PivotDateCondition,
	serial: number,
	date1904: boolean,
): boolean {
	if (isDatePeriod(c)) {
		const calendar = /^([QM])(\d{1,2})$/.exec(c.kind);
		if (calendar) {
			const { month } = serialToYmd(serial, date1904);
			const n = Number(calendar[2]);
			return calendar[1] === 'Q' ? Math.floor((month - 1) / 3) + 1 === n : month === n;
		}
		return (
			c.value !== undefined && c.value2 !== undefined && serial >= c.value && serial < c.value2
		);
	}
	const x = c.wholeDay ? Math.floor(serial) : serial;
	const low = c.value;
	const high = c.value2 ?? c.value;
	switch (c.kind) {
		case 'dateEqual':
			return x === low;
		case 'dateNotEqual':
			return x !== low;
		case 'dateOlderThan':
			return x < low;
		case 'dateOlderThanOrEqual':
			return x <= low;
		case 'dateNewerThan':
			return x > low;
		case 'dateNewerThanOrEqual':
			return x >= low;
		case 'dateBetween':
			return x >= low && x <= high;
		case 'dateNotBetween':
			return x < low || x > high;
	}
}

/**
 * The fields a date filter can name: date fields on the rows or columns, and the date fields
 * whose groups are on them (Excel files a filter on `Months (Date)` under `Date`).
 */
export function pivotDateFilterFields(
	pivot: Pick<PivotTable, 'dateFields' | 'dateGroups'>,
	axisFields: readonly string[],
): string[] {
	const dates = new Set(pivot.dateFields ?? []);
	const out = axisFields.filter((name) => dates.has(name));
	for (const name of axisFields) {
		const base = groupFieldBase(pivot, name);
		if (base && dates.has(base) && !out.includes(base)) out.push(base);
	}
	return out;
}

/**
 * The date field a Date Filter chosen on the axis field `name` applies to: the field itself when
 * it holds dates, the date field of a date group field, else undefined (no Date Filters).
 */
export function pivotDateFilterField(
	pivot: Pick<PivotTable, 'dateFields' | 'dateGroups'>,
	name: string,
): string | undefined {
	const field = pivot.dateFields?.includes(name) ? name : groupFieldBase(pivot, name);
	return field && pivot.dateFields?.includes(field) ? field : undefined;
}

/** The date field a derived group field (`Months (Date)`) stands for, if it is one. */
export function groupFieldBase(
	pivot: Pick<PivotTable, 'dateGroups'>,
	name: string,
): string | undefined {
	return pivot.dateGroups?.find((group) =>
		dateGroupUnits(group).some((unit) => dateGroupFieldName(unit, group.field, group) === name),
	)?.field;
}

/** Checks a date filter's arguments; throws a user-facing message. */
export function validateDateCondition(c: PivotDateCondition): void {
	const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
	if (isDateComparison(c)) {
		const between = /Between$/.test(c.kind);
		if (
			!finite(c.value) ||
			(between ? !finite(c.value2) || c.value2! < c.value : c.value2 !== undefined) ||
			(c.wholeDay !== undefined && typeof c.wholeDay !== 'boolean')
		)
			throw new Error('Enter valid dates for the date filter.');
		return;
	}
	if (
		(c.value !== undefined || c.value2 !== undefined) &&
		(!isRelativePeriod(c.kind) || !finite(c.value) || !finite(c.value2) || c.value2! <= c.value!)
	)
		throw new Error('Enter valid dates for the date filter.');
}

/**
 * The conditions with every relative period evaluated again for the day `today`, as a refresh
 * does. Returns the same list when nothing changed.
 */
export function evaluateDatePeriods(
	conditions: PivotCondition[],
	today: number,
	date1904: boolean,
): PivotCondition[] {
	let changed = false;
	const next = conditions.map((c) => {
		if (!isDatePeriod(c) || !isRelativePeriod(c.kind)) return c;
		const range = pivotPeriodRange(c.kind, today, date1904)!;
		if (c.value === range.start && c.value2 === range.end) return c;
		changed = true;
		return { ...c, value: range.start, value2: range.end };
	});
	return changed ? next : conditions;
}
