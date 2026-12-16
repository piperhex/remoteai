import type { CallContext } from '../context';
import { weekdayOf } from '../date-serial';
import { ERR, fail, isError, type Value } from '../values';
import { num, scalar, spec, withScalarRefs } from './helpers';
import type { FunctionSpec } from './types';

const C = 'Date & Time';

/** Weekend days (0 = Sunday) for NETWORKDAYS.INTL / WORKDAY.INTL weekend arguments. */
function weekendDays(value: Value | undefined): Set<number> {
	const v = scalar(value);
	if (v === null || value === undefined) return new Set([0, 6]);
	if (typeof v === 'string') {
		if (!/^[01]{7}$/.test(v)) fail(ERR.VALUE);
		const days = new Set<number>();
		// The string starts with Monday; all seven ("1111111") leaves no working days (WORKDAY.INTL
		// rejects it, NETWORKDAYS.INTL counts 0).
		for (let i = 0; i < 7; i++) if (v[i] === '1') days.add((i + 1) % 7);
		return days;
	}
	const code = Math.trunc(num(v));
	if (code >= 1 && code <= 7) {
		const first = (code + 5) % 7; // 1 -> Sat+Sun, 2 -> Sun+Mon, ...
		return new Set([first, (first + 1) % 7]);
	}
	if (code >= 11 && code <= 17) return new Set([code - 11]);
	return fail(ERR.NUM);
}

function holidaySet(ctx: CallContext, value: Value | undefined): Set<number> {
	const out = new Set<number>();
	if (value === undefined || value === null) return out;
	ctx.forEach(value, (v) => {
		if (isError(v)) fail(v);
		if (typeof v === 'number') out.add(Math.floor(v));
		else if (v !== null) out.add(Math.floor(num(v)));
	});
	return out;
}

// Working days are counted and stepped a whole week at a time, and holidays are applied through a
// sorted list, so the cost depends on the holiday count, not on the span or the day count (a
// day-by-day loop took a billion steps for WORKDAY(1,1E9)). The results are those of the
// day-by-day definition.

/** The holidays that fall on working days, sorted and distinct. */
function holidayList(holidays: Set<number>, weekend: Set<number>, ctx: CallContext): number[] {
	const out: number[] = [];
	for (const h of holidays) if (!weekend.has(weekdayOf(h, ctx.date1904))) out.push(h);
	return out.sort((a, b) => a - b);
}

/** The number of entries of a sorted list `< x`, or `<= x` when `inclusive`. */
function countBelow(list: number[], x: number, inclusive: boolean): number {
	let lo = 0;
	let hi = list.length;
	while (lo < hi) {
		const mid = (lo + hi) >> 1;
		const value = list[mid]!;
		if (value < x || (inclusive && value === x)) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** Working days (holidays not counted out) in the inclusive span `[lo, hi]`, `lo <= hi`. */
function countWork(lo: number, hi: number, weekend: Set<number>, ctx: CallContext): number {
	const weeks = Math.floor((hi - lo + 1) / 7);
	let count = weeks * (7 - weekend.size);
	for (let d = lo + weeks * 7; d <= hi; d++) if (!weekend.has(weekdayOf(d, ctx.date1904))) count++;
	return count;
}

function networkDays(
	start: number,
	end: number,
	weekend: Set<number>,
	holidays: Set<number>,
	ctx: CallContext,
): number {
	const a = Math.floor(start);
	const b = Math.floor(end);
	// Past Number.MAX_SAFE_INTEGER a day has no next day (d + 1 === d), so no count can step there.
	if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return fail(ERR.NUM);
	const lo = Math.min(a, b);
	const hi = Math.max(a, b);
	const list = holidayList(holidays, weekend, ctx);
	const count =
		countWork(lo, hi, weekend, ctx) - (countBelow(list, hi, true) - countBelow(list, lo, false));
	return count === 0 ? 0 : a <= b ? count : -count;
}

/** The day `steps` working days (holidays not counted out) from `from`; the sign is the direction. */
function advance(from: number, steps: number, weekend: Set<number>, ctx: CallContext): number {
	const direction = steps > 0 ? 1 : -1;
	const wanted = Math.abs(steps);
	const perWeek = 7 - weekend.size;
	// Whole weeks first, leaving 1 to `perWeek` working days to step so the result is a working day.
	const weeks = Math.floor((wanted - 1) / perWeek);
	let d = from + direction * 7 * weeks;
	let remaining = wanted - weeks * perWeek;
	while (remaining > 0) {
		d += direction;
		if (!weekend.has(weekdayOf(d, ctx.date1904))) remaining--;
	}
	return d;
}

function workday(
	start: number,
	days: number,
	weekend: Set<number>,
	holidays: Set<number>,
	ctx: CallContext,
): number {
	const from = Math.floor(start);
	const n = Math.trunc(days);
	if (weekend.size >= 7) fail(ERR.VALUE);
	if (!Number.isSafeInteger(from) || !Number.isSafeInteger(n)) return fail(ERR.NUM);
	if (n === 0) return from;
	// Day by day, the first step forward from below -1 was already below serial 0.
	if (n > 0 && from < -1) return fail(ERR.NUM);
	const list = holidayList(holidays, weekend, ctx);
	// The result is at most this far away (each holiday passed adds one working day). Past
	// Number.MAX_SAFE_INTEGER a day has no next day, so a result out there is an error, not a loop.
	const reach = 7 * Math.ceil((Math.abs(n) + list.length) / (7 - weekend.size)) + 7;
	if (Math.abs(from) + reach > Number.MAX_SAFE_INTEGER) return fail(ERR.NUM);
	// Each holiday between the start and the result moves the result one working day further. The
	// count only grows as the result moves out, so starting from none reaches the real result (the
	// least fixed point) within one pass per holiday.
	let skipped = 0;
	let result = from;
	for (let i = 0; i <= list.length + 1; i++) {
		result = advance(from, n > 0 ? n + skipped : n - skipped, weekend, ctx);
		const inside =
			n > 0
				? countBelow(list, result, true) - countBelow(list, from, true)
				: countBelow(list, from, false) - countBelow(list, result, false);
		if (inside === skipped) break;
		skipped = inside;
	}
	// Stepping back past serial 0 is an error, as it was day by day.
	return result < 0 ? fail(ERR.NUM) : result;
}

export const WORKDAY_FUNCTIONS: FunctionSpec[] = [
	withScalarRefs(
		[0, 1],
		spec(
			'NETWORKDAYS',
			C,
			'NETWORKDAYS(start_date, end_date, [holidays])',
			'Whole working days between two dates.',
			2,
			3,
			(args, ctx) =>
				networkDays(num(args[0]), num(args[1]), new Set([0, 6]), holidaySet(ctx, args[2]), ctx),
			['value', 'value', 'any'],
		),
	),
	withScalarRefs(
		[0, 1],
		spec(
			'NETWORKDAYS.INTL',
			C,
			'NETWORKDAYS.INTL(start_date, end_date, [weekend], [holidays])',
			'Working days between dates with custom weekends.',
			2,
			4,
			(args, ctx) =>
				networkDays(
					num(args[0]),
					num(args[1]),
					weekendDays(args[2]),
					holidaySet(ctx, args[3]),
					ctx,
				),
			['value', 'value', 'value', 'any'],
		),
	),
	withScalarRefs(
		[0, 1],
		spec(
			'WORKDAY',
			C,
			'WORKDAY(start_date, days, [holidays])',
			'The date a number of working days away.',
			2,
			3,
			(args, ctx) =>
				workday(num(args[0]), num(args[1]), new Set([0, 6]), holidaySet(ctx, args[2]), ctx),
			['value', 'value', 'any'],
		),
	),
	withScalarRefs(
		[0, 1],
		spec(
			'WORKDAY.INTL',
			C,
			'WORKDAY.INTL(start_date, days, [weekend], [holidays])',
			'The date a number of working days away with custom weekends.',
			2,
			4,
			(args, ctx) =>
				workday(num(args[0]), num(args[1]), weekendDays(args[2]), holidaySet(ctx, args[3]), ctx),
			['value', 'value', 'value', 'any'],
		),
	),
];
