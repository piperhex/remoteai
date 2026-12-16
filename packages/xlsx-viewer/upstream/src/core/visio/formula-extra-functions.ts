import { visioIsoDateSerial } from './date-cache';
import { formulaFailure } from './formula';
import type { VisioFormulaValue } from './formula';

/**
 * Remaining ShapeSheet functions with a bounded, documented subset: STRSAMEEX comparison flags,
 * FORMAT pictures, DATE, TIME and the angle and point conversions between a shape and its parent.
 * Anything outside the subset is refused as unsupported instead of guessed.
 * https://learn.microsoft.com/en-us/office/client-developer/visio/strsameex-function
 * https://learn.microsoft.com/en-us/office/client-developer/visio/format-function
 */

const IGNORE_CASE = 1,
	IGNORE_NONSPACE = 2,
	IGNORE_SYMBOLS = 4;

/** STRSAMEEX flags are the Windows NORM_* bits; case, nonspacing marks and symbols are handled. */
export function strSameEx(a: string, b: string, flags: number): boolean {
	if (!Number.isInteger(flags) || flags < 0)
		return formulaFailure('value', 'STRSAMEEX flags must be a whole number');
	if (flags & ~(IGNORE_CASE | IGNORE_NONSPACE | IGNORE_SYMBOLS))
		return formulaFailure('unsupported', 'STRSAMEEX with kana or width comparison flags');
	const fold = (text: string) => {
		let result = text;
		if (flags & IGNORE_NONSPACE) result = result.normalize('NFD').replace(/\p{Mn}/gu, '');
		if (flags & IGNORE_SYMBOLS) result = result.replace(/[\p{P}\p{S}\s]/gu, '');
		return flags & IGNORE_CASE ? result.toLowerCase() : result;
	};
	return fold(a) === fold(b);
}

const IGNORE_WIDTH = 0x20000;
const invariantWidthText = /^[\x20-\x7e\u3000\uff01-\uff5e]*$/u;

/**
 * Documented four-argument STRSAMEEX with the invariant LCID, restricted to printable ASCII
 * and its full-width counterparts. The alphabet check makes NFKC a width-only fold here.
 * https://learn.microsoft.com/en-us/openspecs/sharepoint_protocols/ms-vsdx/8591a495-a06a-4d90-a966-06ef21224706
 */
export function strSameExInvariant(a: string, b: string, flags: number): boolean {
	if (
		flags !== 0 &&
		flags !== IGNORE_CASE &&
		flags !== IGNORE_WIDTH &&
		flags !== (IGNORE_WIDTH | IGNORE_CASE)
	)
		return formulaFailure('unsupported', 'STRSAMEEX requires supported invariant flags');
	if (!invariantWidthText.test(a) || !invariantWidthText.test(b))
		return formulaFailure(
			'unsupported',
			'STRSAMEEX invariant comparison requires printable ASCII or full-width ASCII',
		);
	const foldWidth = (flags & IGNORE_WIDTH) !== 0;
	return strSameEx(
		foldWidth ? a.normalize('NFKC') : a,
		foldWidth ? b.normalize('NFKC') : b,
		flags & IGNORE_CASE,
	);
}

/**
 * FORMAT(number, picture) for numeric pictures made of `0`, `#`, `.`, `,` and a trailing `%`
 * (for example `0.00`, `#,##0.0`, `0%`). Section lists, dates, exponents and literals are refused.
 */
export function formatNumberPicture(value: VisioFormulaValue, picture: string): string {
	if (value.unit !== 'scalar') return formulaFailure('unit', 'FORMAT requires a plain number');
	const match = /^([#,0]*)(?:\.([0#]*))?(%?)$/.exec(picture);
	const integerPicture = match?.[1] ?? '';
	if (
		!match ||
		!integerPicture.includes('0') ||
		/0,*#/.test(integerPicture) ||
		integerPicture.startsWith(',') ||
		integerPicture.endsWith(',') ||
		integerPicture.includes(',,') ||
		/0#/.test(match[2] ?? '')
	)
		return formulaFailure('unsupported', `FORMAT picture "${picture}"`);
	const fractionPicture = match[2] ?? '',
		percent = match[3] === '%',
		grouped = integerPicture.includes(',');
	const minInteger = (integerPicture.match(/0/g) ?? []).length;
	const minFraction = (fractionPicture.match(/0/g) ?? []).length;
	const maxFraction = fractionPicture.length;
	const scaled = percent ? value.value * 100 : value.value;
	// Half away from zero on the decimal digits, as a spreadsheet picture does.
	const factor = 10 ** maxFraction;
	const rounded = (Math.sign(scaled) * Math.round(Math.abs(scaled) * factor + 1e-9)) / factor;
	const [digits = '', decimals = ''] = Math.abs(rounded).toFixed(maxFraction).split('.');
	let whole = digits.replace(/^0+/, '').padStart(minInteger, '0');
	if (grouped) whole = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
	let fraction = decimals;
	while (fraction.length > minFraction && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
	const negative = rounded < 0;
	return `${negative ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}${percent ? '%' : ''}`;
}

// These literal length-unit spellings were checked against FORMATEX in Visio 16.
const formatLengthInches = new Map([
	['in', 1],
	['inch', 1],
	['cm', 1 / 2.54],
	['mm', 1 / 25.4],
	['ft', 12],
	['m', 100 / 2.54],
]);

function formatLengthScale(unit: string | undefined): number | undefined {
	if (!unit) return undefined;
	const scale = formatLengthInches.get(unit.toLowerCase());
	if (scale === undefined)
		return formulaFailure('unsupported', 'FORMATEX unit outside the supported length units');
	return scale;
}

/** FORMATEX for invariant zero-padded numeric pictures with explicit length conversions. */
export function formatNumericPictureEx(
	value: VisioFormulaValue,
	picture: string,
	sourceUnit: string | undefined,
	destinationUnit: string | undefined,
): string {
	if (picture.length > 64 || !/^(?:0+|#,##0)(?:\.0+)?$/u.test(picture))
		return formulaFailure('unsupported', 'FORMATEX picture outside the supported numeric formats');
	const source = formatLengthScale(sourceUnit);
	const destination = formatLengthScale(destinationUnit);
	let amount: number;
	if (value.unit === 'length' && destination !== undefined) {
		// The evaluator already stores a typed length in inches; the source unit is ignored.
		amount = value.value / destination;
	} else if (value.unit === 'scalar' && destination === undefined) {
		amount = value.value;
	} else if (value.unit === 'scalar' && source !== undefined && destination !== undefined) {
		amount = value.value * (source / destination);
	} else {
		return formulaFailure(
			'unsupported',
			'FORMATEX requires explicit units for the length conversion',
		);
	}
	if (!Number.isFinite(amount) || Math.abs(amount) >= 1e21)
		return formulaFailure('unsupported', 'FORMATEX result outside the supported numeric range');
	return formatNumberPicture({ value: amount, unit: 'scalar' }, picture);
}

const dateEpochMs = Date.UTC(1899, 11, 30);
const secondsPerDay = 86_400;
const millisecondsPerDay = secondsPerDay * 1000;
const lastCanonicalDate = 2_958_465;
export const dateTimePartFunctions = new Set([
	'YEAR',
	'MONTH',
	'DAY',
	'DAYOFYEAR',
	'HOUR',
	'MINUTE',
	'SECOND',
]);

/** Read a calendar or clock component from a Visio date serial or supported text. */
export function visioDateTimePart(
	name: string,
	serial: VisioFormulaValue | string,
): VisioFormulaValue {
	const clockPart = name === 'HOUR' || name === 'MINUTE' || name === 'SECOND';
	if (typeof serial === 'string')
		serial = clockPart ? visioTimeValue(serial) : visioDateValue(serial);
	if (serial.unit !== 'scalar' && serial.unit !== 'time')
		return formulaFailure('unsupported', `${name} requires a date serial`);
	if (serial.value < 0)
		return formulaFailure(
			serial.unit === 'time' ? 'unsupported' : 'value',
			`${name} requires a nonnegative date serial`,
		);
	if (clockPart) {
		if (serial.value > 0xffff_ffff)
			return formulaFailure('value', `${name} date serial is outside the supported clock range`);
		// Clock fields round the fractional day to whole seconds. Near midnight,
		// Visio returns hour 24 without changing the whole-day calendar fields.
		const seconds = Math.round((serial.value % 1) * secondsPerDay);
		const value =
			name === 'HOUR'
				? Math.floor(seconds / 3600)
				: name === 'MINUTE'
					? Math.floor(seconds / 60) % 60
					: seconds % 60;
		return { value, unit: 'scalar' };
	}
	const date = new Date(dateEpochMs + Math.trunc(serial.value) * millisecondsPerDay);
	if (!Number.isFinite(date.getTime()))
		return formulaFailure('unsupported', `${name} date is outside the supported calendar range`);
	if (name === 'YEAR') return { value: date.getUTCFullYear(), unit: 'scalar' };
	if (name === 'MONTH') return { value: date.getUTCMonth() + 1, unit: 'scalar' };
	if (name === 'DAY') return { value: date.getUTCDate(), unit: 'scalar' };
	const year = date.getUTCFullYear();
	// Every supported serial is in 1899 or later, so Date.UTC's 0-99 year remapping is irrelevant.
	const dayOfYear = (date.getTime() - Date.UTC(year, 0, 1)) / millisecondsPerDay + 1;
	return { value: dayOfYear, unit: 'scalar' };
}

/** DATE(year, month, day) as an OLE date serial (days since 1899-12-30). */
export function visioDateSerial(year: number, month: number, day: number): number {
	if (![year, month, day].every(Number.isInteger))
		return formulaFailure('value', 'DATE requires whole numbers');
	if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31)
		return formulaFailure('value', 'DATE is outside the calendar');
	const date = new Date(0);
	date.setUTCFullYear(year, month - 1, day);
	if (date.getUTCMonth() !== month - 1) return formulaFailure('value', 'DATE is not a real day');
	return (date.getTime() - dateEpochMs) / millisecondsPerDay;
}

/** Numeric DATE truncates and normalizes components, unlike date text. */
export function visioDateFromComponents(year: number, month: number, day: number): number {
	const wholeYear = Math.trunc(year);
	const wholeMonth = Math.trunc(month);
	const wholeDay = Math.trunc(day);
	if (
		wholeYear < 1900 ||
		wholeYear > 9999 ||
		wholeMonth < -0x8000 ||
		wholeMonth > 0x7fff ||
		wholeDay <= -0x8000 ||
		wholeDay > 0x7fff
	)
		return visioDateSerial(year, month, day);
	const serial = (Date.UTC(wholeYear, wholeMonth - 1, wholeDay) - dateEpochMs) / millisecondsPerDay;
	if (serial < 0 || serial > lastCanonicalDate)
		return formulaFailure('unsupported', 'DATE is outside the canonical VSDX date range');
	return serial;
}

const lastTextDateSerial = 2_556_700; // 8900-01-01
const dateValueText = /^ *(\d{4})-(\d{1,2})-(\d{1,2})(?: +(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)? *$/u;
const dateValueMeridiem =
	/^ *(\d{4})-(\d{1,2})-(\d{1,2}) +(\d{1,2})(?::(\d{1,2})(?::(\d{1,2}))?)? *([ap])m *$/iu;

/**
 * DATETIME accepts an OLE serial and retains both the day and fractional clock.
 * https://learn.microsoft.com/en-us/office/client-developer/visio/datetime-function
 */
export function visioDateTime(value: VisioFormulaValue | string): VisioFormulaValue {
	if (typeof value === 'string') return visioDateValue(value, true);
	if ((value.unit !== 'scalar' && value.unit !== 'time') || value.value < 0)
		return formulaFailure('unsupported', 'DATETIME requires a nonnegative date serial');
	if (Math.trunc(value.value) > lastCanonicalDate)
		return formulaFailure('unsupported', 'DATETIME outside the canonical VSDX date range');
	return { value: value.value, unit: 'time' };
}

export function visioFormulaIsoSerial(text: string): number | undefined {
	// ShapeSheet requires a seconds field and discards a checked fractional suffix.
	if (text.length < 19 || text.length > 24 || text[10] !== 'T' || text[16] !== ':') return;
	if (text.length > 19 && !/^\.[0-9]{1,4}$/u.test(text.slice(19))) return;
	const serial = visioIsoDateSerial(text.slice(0, 19));
	return serial !== undefined && serial >= 0 ? serial : undefined;
}

function clockHour(hour: number, meridiem?: string): number {
	// Visio applies AM/PM to 0–12 but keeps an explicit 24-hour value from 13–23.
	return meridiem && hour <= 12 ? (hour % 12) + (meridiem.toLowerCase() === 'p' ? 12 : 0) : hour;
}

function yearFirstDateSerial(date: RegExpExecArray): number {
	const [, year, month, day, hours = '0', minute = '0', second = '0', meridiem] = date;
	const hour = clockHour(Number(hours), meridiem);
	// Pre-epoch dates cannot be saved by the canonical writer.
	if (Number(year) < 1899)
		return formulaFailure('unsupported', 'DATEVALUE text outside the supported calendar');
	if (hour > 23 || Number(minute) > 59 || Number(second) > 59)
		return formulaFailure('value', 'DATEVALUE clock component is out of range');
	const serial = visioDateSerial(Number(year), Number(month), Number(day));
	// Desktop Visio parses calendar text through 8900-01-01, unlike numeric serials.
	if (serial > lastTextDateSerial) return formulaFailure('value', 'Date text is out of range');
	return serial + (hour * 3600 + +minute * 60 + +second) / secondsPerDay;
}

const localizedDayOfYearDatePattern =
	/^ *(?<first>\d{1,2})(?<separator>[./-])(?<second>\d{1,2})\k<separator>(?<year>\d{4})(?: +(?<hour>\d{1,2}):(?<minute>\d{1,2})(?::(?<seconds>\d{1,2}))?)? *$/u;
// Only the locale, separator and date order combinations measured in desktop Visio.
const dayOfYearDateLocales = new Map([
	[1031, { separators: '.', monthFirst: false }],
	[1033, { separators: '/', monthFirst: true }],
	[1036, { separators: '/-', monthFirst: false }],
	[2057, { separators: '/', monthFirst: false }],
]);

export function hasDayOfYearDateLocale(locale: number): boolean {
	return dayOfYearDateLocales.has(locale);
}

/** DAYOFYEAR's measured four-digit, numeric text dates, with an optional 24-hour clock. */
export function visioLocalizedDayOfYearSerial(text: string, locale: number): number | undefined {
	const convention = dayOfYearDateLocales.get(locale);
	if (!convention || text.length > 64) return;
	const groups = localizedDayOfYearDatePattern.exec(text)?.groups;
	if (!groups) return;
	const {
		first,
		second,
		year: yearText,
		separator,
		hour = '0',
		minute = '0',
		seconds = '0',
	} = groups;
	if (!first || !second || !yearText || !separator || !convention.separators.includes(separator))
		return;
	let [month, day] = convention.monthFirst
		? [Number(first), Number(second)]
		: [Number(second), Number(first)];
	const year = Number(yearText);
	if (year < 1900 || month === 0 || day === 0) return;
	// Native falls back to the reverse order when only one of the fields can be the month.
	if (month > 12 && day <= 12) [month, day] = [day, month];
	if (+hour > 23 || +minute > 59 || +seconds > 59)
		return formulaFailure('value', 'DAYOFYEAR clock component is out of range');
	const serial = visioDateSerial(year, month, day);
	if (serial > lastTextDateSerial) return formulaFailure('value', 'Date text is out of range');
	return serial;
}

/** Supported locale-neutral year-first dates and standalone clocks with a verified LCID. */
export function visioFormulaLocaleDateSerial(text: string): number | undefined {
	if (text.length > 64) return;
	const date = text.replace(/^ +| +$/gu, '');
	if (!date.includes('-')) return clockTextSerial(text);
	if (date[10] === 'T') return visioFormulaIsoSerial(date);
	const meridiem = dateValueMeridiem.exec(date);
	if (meridiem) {
		const serial = yearFirstDateSerial(meridiem);
		return serial >= 0 ? serial : undefined;
	}
	if (date.length !== 10 && !(date.length === 19 && date[10] === ' ' && date[16] === ':')) return;
	const canonical = date.length === 10 ? date : date.slice(0, 10) + 'T' + date.slice(11);
	const serial = visioIsoDateSerial(canonical);
	return serial !== undefined && serial >= 0 && Math.floor(serial) <= lastTextDateSerial
		? serial
		: undefined;
}

/** DATEVALUE strips the time; DATETIME shares the calendar-text validation and keeps the clock. */
export function visioDateValue(
	value: VisioFormulaValue | string,
	includeClock = false,
): VisioFormulaValue {
	let serial: number;
	if (typeof value === 'string') {
		if (includeClock ? !value.trim() : /^ *$/u.test(value))
			return formulaFailure('value', 'A date is required');
		const days = visioFormulaIsoSerial(value) ?? clockTextSerial(value);
		if (days !== undefined) return { value: includeClock ? days : Math.floor(days), unit: 'time' };
		const date =
			value.length <= 64 ? (dateValueText.exec(value) ?? dateValueMeridiem.exec(value)) : null;
		if (!date) return formulaFailure('unsupported', 'DATEVALUE with locale-dependent date text');
		serial = yearFirstDateSerial(date);
		if (!includeClock) serial = Math.floor(serial);
	} else {
		if ((value.unit !== 'scalar' && value.unit !== 'time') || value.value < 0)
			return formulaFailure('unsupported', 'DATEVALUE requires a nonnegative date serial');
		serial = Math.trunc(value.value);
	}
	if (serial < 0 || serial > lastCanonicalDate)
		return formulaFailure('unsupported', 'DATEVALUE outside the canonical VSDX date range');
	return { value: serial, unit: 'time' };
}

/**
 * WEEKDAY uses the whole OLE day: 1899-12-30 was Saturday.
 * https://learn.microsoft.com/en-us/office/client-developer/visio/weekday-function-visioshapesheet
 */
export function visioWeekday(value: VisioFormulaValue | string): VisioFormulaValue {
	const date = typeof value === 'string' ? visioDateValue(value) : value;
	if (date.unit !== 'scalar' && date.unit !== 'time')
		return formulaFailure('unsupported', 'WEEKDAY requires a date serial');
	if (date.value < 0 && date.unit === 'time')
		return formulaFailure('unsupported', 'WEEKDAY with a negative date value');
	if (date.value < 0 || date.value > 0xffff_ffff)
		return formulaFailure('value', 'WEEKDAY date serial is out of range');
	const day = Math.trunc(date.value);
	if (day > lastCanonicalDate)
		return formulaFailure('unsupported', 'WEEKDAY beyond the canonical VSDX date range');
	return { value: ((day + 5) % 7) + 1, unit: 'scalar' };
}

function timeComponent(value: VisioFormulaValue): number {
	if (value.unit !== 'scalar') return formulaFailure('unit', 'TIME requires plain numbers');
	// Visio truncates to a signed 32-bit integer and keeps only its low 16 bits.
	// Out-of-range inputs become zero components rather than wrapping from wider integers.
	const integer = Math.trunc(value.value);
	return integer >= -0x8000_0000 && integer <= 0x7fff_ffff ? integer & 0xffff : 0;
}

/** TIME(hour, minute, second) as the fraction of a day since midnight. */
export function visioTimeSerial({
	hour,
	minute,
	second,
}: {
	hour: VisioFormulaValue;
	minute: VisioFormulaValue;
	second: VisioFormulaValue;
}): VisioFormulaValue {
	const seconds = timeComponent(hour) * 3600 + timeComponent(minute) * 60 + timeComponent(second);
	return { value: (seconds % secondsPerDay) / secondsPerDay, unit: 'time' };
}

const clockText = /^(\d{1,2})(?: *: *(\d{1,2})(?: *: *(\d{1,2}))?)?(?: *([ap])m?)?$/iu;

function clockTextSerial(source: string): number | undefined {
	if (source.length > 64 || /[^\x20-\x7e]/u.test(source)) return undefined;
	const clock = source.trim();
	if (clock === '') return formulaFailure('value', 'TIMEVALUE requires a clock time');
	const match = clockText.exec(clock);
	if (!match) return undefined;
	const [, hours, minutes, seconds, meridiem] = match;
	const hour = clockHour(Number(hours), meridiem);
	const minute = Number(minutes ?? 0),
		second = Number(seconds ?? 0);
	if ((minutes === undefined && meridiem === undefined) || hour > 23 || minute > 59 || second > 59)
		return formulaFailure('value', 'TIMEVALUE clock component is out of range');
	return (hour * 3600 + minute * 60 + second) / secondsPerDay;
}

/** TIMEVALUE extracts the clock from a nonnegative serial or supported date/clock text. */
export function visioTimeValue(value: VisioFormulaValue | string): VisioFormulaValue {
	if (typeof value === 'string') {
		if (!value.includes('-')) {
			const serial = clockTextSerial(value);
			if (serial === undefined)
				return formulaFailure('unsupported', 'TIMEVALUE with locale-dependent clock text');
			return { value: serial, unit: 'time' };
		}
		value = visioDateValue(value, true);
	}
	if (value.unit !== 'scalar' && value.unit !== 'time')
		return formulaFailure('unsupported', 'TIMEVALUE with a unit-bearing non-date argument');
	if (value.value < 0)
		return formulaFailure('unsupported', 'TIMEVALUE with a negative date serial');
	const fraction = value.value % 1;
	if (Math.round(fraction * secondsPerDay) === secondsPerDay)
		return formulaFailure(
			'unsupported',
			'TIMEVALUE cache rounding across midnight is not supported',
		);
	return { value: fraction, unit: 'time' };
}

export interface ShapeFrame {
	pinX: number;
	pinY: number;
	locPinX: number;
	locPinY: number;
	/** Radians. */
	angle: number;
}

/** ANGLETOLOC: an angle seen from the shape's parent, seen from the shape itself. */
export const angleToLocal = (frame: ShapeFrame, angle: number): number => angle - frame.angle;

/** LOCTOPAR: a point in the shape's local frame, expressed in its parent's frame. */
export function localToParent(frame: ShapeFrame, x: number, y: number): [number, number] {
	const dx = x - frame.locPinX,
		dy = y - frame.locPinY,
		cos = Math.cos(frame.angle),
		sin = Math.sin(frame.angle);
	return [frame.pinX + dx * cos - dy * sin, frame.pinY + dx * sin + dy * cos];
}
