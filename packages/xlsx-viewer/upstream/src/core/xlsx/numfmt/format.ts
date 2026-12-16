import { type CellValue, isCellError } from '../model';
import { chooseSection, type CompiledSection, compileFormat } from './compile';
import { isElapsedOnly, renderDate, renderElapsedOnly } from './date';
import { renderFraction } from './fraction';
import { formatGeneral } from './general';
import { localizedBuiltin } from './locale';
import { renderNumber } from './number';
import type { DatePart, FormatOptions, FormattedValue, NumberFormatFill, Token } from './types';

/** What Excel shows when a value does not fit its format (negative date, no matching section). */
export const OVERFLOW_TEXT = '########';

const result = (text: string, section?: CompiledSection): FormattedValue =>
	section?.color ? { text, color: section.color } : { text };

function tokenSource(tok: Token): string {
	switch (tok.t) {
		case 'lit':
			return tok.v;
		case 'digit':
			return tok.c;
		case 'num':
			return tok.v;
		case 'point':
			return '.';
		case 'comma':
			return ',';
		case 'percent':
			return '%';
		case 'slash':
			return '/';
		case 'exp':
			return tok.plus ? 'E+' : 'E-';
		case 'general':
			return 'General';
		case 'date':
			return tok.part === 'min' ? 'm' : tok.part === 'mmin' ? 'mm' : tok.part;
		case 'ampm':
			return tok.kind;
		case 'subsec':
			return `.${'0'.repeat(tok.digits)}`;
		case 'elapsed':
			return tok.unit.repeat(tok.width);
		default:
			return '';
	}
}

function formatText(text: string, section: CompiledSection | undefined): FormattedValue {
	if (!section) return { text };
	let out = '';
	for (const tok of section.tokens) out += tok.t === 'text' ? text : tokenSource(tok);
	return result(out, section);
}

/** Renders `|v|` with a general/number/fraction section; `zero` when it displays as zero. */
function renderAbs(
	v: number,
	section: CompiledSection,
	options: FormatOptions,
	generalWidth?: number,
): { text: string; zero: boolean; fill?: NumberFormatFill } {
	if (section.fraction) return renderFraction(v, section.fraction);
	const locale = options.locale;
	if (section.number) return renderNumber(v, section.number, locale);
	const plain = formatGeneral(Math.abs(v), generalWidth);
	const general = locale ? plain.replace('.', locale.decimal) : plain;
	let text = '';
	for (const tok of section.tokens) {
		text += tok.t === 'general' || tok.t === 'text' ? general : tokenSource(tok);
	}
	return { text, zero: plain === '0' };
}

/** `#` repeated across `width` (at least one), Excel's display for a number that does not fit. */
function hashFill(options: FormatOptions): string {
	const width = options.width ?? 0;
	const one = options.measure ? options.measure('#') : 1;
	return '#'.repeat(Math.max(1, Math.floor(one > 0 ? width / one : width)));
}

/** The code Excel shows: a built-in format's regional form under a locale, a declared one as written. */
const shownCode = (format: string, options: FormatOptions): string =>
	options.locale && !options.declared ? localizedBuiltin(format, options.locale) : format;

function fitNumber(value: number, format: string, options: FormatOptions): FormattedValue {
	const width = options.width ?? 0;
	const fits = (text: string): boolean =>
		(options.measure ? options.measure(text) : text.length) <= width;
	const first = formatNumber(value, format, options);
	if (fits(first.text) || first.text === OVERFLOW_TEXT) return first;
	const choice = chooseSection(compileFormat(shownCode(format, options)), value);
	const general =
		choice &&
		!choice.section.number &&
		!choice.section.fraction &&
		choice.section.tokens.some((t) => t.t === 'general');
	if (general) {
		for (let w = 10; w >= 1; w--) {
			const next = formatNumber(value, format, options, w);
			if (fits(next.text)) return next;
		}
	}
	const fill = hashFill(options);
	return first.color ? { text: fill, color: first.color } : { text: fill };
}

function formatNumber(
	value: number,
	format: string,
	options: FormatOptions,
	generalWidth?: number,
): FormattedValue {
	if (!Number.isFinite(value)) return { text: '#NUM!' };
	const locale = options.locale;
	const compiled = compileFormat(shownCode(format, options));
	const choice = chooseSection(compiled, value);
	if (!choice) return { text: OVERFLOW_TEXT };
	const { section, abs } = choice;
	if (section.kind === 'date') {
		const serial = abs ? Math.abs(value) : value;
		if (isElapsedOnly(section.tokens)) {
			const text = renderElapsedOnly(serial, section.tokens);
			return result(serial < 0 ? `-${text}` : text, section);
		}
		const text = renderDate(
			serial,
			section.tokens,
			options.date1904 ?? false,
			options.calendar,
			locale,
		);
		return text === undefined ? { text: OVERFLOW_TEXT } : result(text, section);
	}
	const { text, zero, fill } = renderAbs(value, section, options, generalWidth);
	const minus = value < 0 && !abs && !zero;
	const formatted = result(minus ? `-${text}` : text, section);
	if (options.includeFill && fill)
		formatted.fill = { character: fill.character, index: fill.index + (minus ? 1 : 0) };
	return formatted;
}

/**
 * Formats a cell value with an Excel number format code (`#,##0.00`, `m/d/yyyy`, `[Red]0;0`, ...).
 * Callers may request fill character positions (`*x`), and padding (`_x`) becomes one space. With
 * `options.width`, numbers are fitted to the cell the way Excel does (see {@link FormatOptions}).
 */
export function formatValue(
	value: CellValue,
	format: string,
	options: FormatOptions = {},
): FormattedValue {
	if (value === null) return { text: '' };
	if (typeof value === 'boolean') return { text: value ? 'TRUE' : 'FALSE' };
	if (typeof value === 'string') return formatText(value, compileFormat(format).text);
	if (isCellError(value)) return { text: value.error };
	if (options.width !== undefined) return fitNumber(value, format, options);
	return formatNumber(value, format, options);
}

/** True when the format shows numbers as dates or times. */
export function isDateFormat(format: string): boolean {
	return compileFormat(format).isDate;
}

/** Date parts that name a calendar day (year, month, day, era) rather than a time of day. */
const DAY_PARTS: ReadonlySet<DatePart> = new Set([
	'y',
	'yyyy',
	'e',
	'g',
	'b',
	'bbbb',
	'm',
	'mm',
	'mmm',
	'mmmm',
	'mmmmm',
	'd',
	'dd',
	'ddd',
	'dddd',
]);

/**
 * What the section of `format` that shows `value` displays: a calendar date, a time of day or
 * both; `undefined` when that section shows a number, text or a duration (`[h]:mm`).
 */
export function dateTimeParts(
	format: string,
	value: number,
): { date: boolean; time: boolean } | undefined {
	const section = chooseSection(compileFormat(format), value)?.section;
	if (section?.kind !== 'date') return undefined;
	let date = false;
	let time = false;
	for (const token of section.tokens) {
		if (token.t === 'elapsed') return undefined;
		if (token.t === 'date') {
			if (DAY_PARTS.has(token.part)) date = true;
			else time = true;
		} else if (token.t === 'ampm' || token.t === 'subsec') time = true;
	}
	return date || time ? { date, time } : undefined;
}
