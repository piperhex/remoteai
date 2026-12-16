import { formatValue } from '../../numfmt/index';
import { parseNumberText } from '../text-number';
import { ERR, fail, isError } from '../values';
import { bool, int, num, optNum, scalar, spec, str } from './helpers';
import { roundTo } from './math';
import type { FunctionSpec } from './types';
import { windows1252CodePoint, windows1252HighByte } from '../../../text/windows-1252';

const C = 'Text';
/** The longest format TEXT takes and the longest text it returns. */
const MAX_TEXT_RESULT = 255;

/** UTF-16 surrogate code units are not standalone Unicode scalar values. */
function isSurrogate(codePoint: number): boolean {
	return codePoint >= 0xd800 && codePoint <= 0xdfff;
}

/** Formats with thousands separators and fixed decimals (FIXED, DOLLAR). */
function fixed(value: number, decimals: number, commas: boolean): string {
	const d = Math.trunc(decimals);
	const rounded = roundTo(value, d, 'half');
	const abs = Math.abs(rounded);
	let text = abs.toFixed(Math.max(0, Math.min(d, 99)));
	if (commas) {
		const [int = '', frac] = text.split('.');
		text = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',') + (frac !== undefined ? `.${frac}` : '');
	}
	return rounded < 0 ? `-${text}` : text;
}

/** Text-to-number conversion with explicit separator grammar, separate from VALUE coercion. */
function numberValue(input: string, decimal: string, group: string): number {
	if (!decimal || !group || decimal === group) return fail(ERR.VALUE);
	let text = input.replace(/[ \t\r\n]/g, '');
	let percents = 0;
	// An explicitly selected '%' is a delimiter, not a percentage suffix.
	function stripPercentEdges() {
		if (decimal === '%' || group === '%') return;
		let start = 0;
		let end = text.length;
		while (start < end && text[start] === '%') start++;
		while (end > start && text[end - 1] === '%') end--;
		percents += start + text.length - end;
		text = text.slice(start, end);
	}
	stripPercentEdges();
	const negative = text.startsWith('(') && text.endsWith(')');
	if (negative) {
		text = text.slice(1, -1);
		stripPercentEdges();
		if (!text || /^[+-]/.test(text)) return fail(ERR.VALUE);
	}
	const decimalAt = text.indexOf(decimal);
	if (decimalAt >= 0 && text.indexOf(group, decimalAt + 1) >= 0) return fail(ERR.VALUE);
	text = text.split(group).join('');
	if (!text) return negative ? fail(ERR.VALUE) : 0;
	if (decimal !== '.') text = text.replace(decimal, '.');
	if (!/^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(text)) return fail(ERR.VALUE);
	const value = Number(text);
	if (!Number.isFinite(value)) return fail(ERR.VALUE);
	// Scale in chunks so 100^n cannot overflow before the division.
	let result = negative ? -value : value;
	while (percents > 100 && result !== 0) {
		result /= 1e200;
		percents -= 100;
	}
	return result === 0 ? 0 : result / 100 ** percents;
}

/** Conversions between numbers, codes and text. */
export const TEXT_CONVERT: FunctionSpec[] = [
	spec(
		'TEXT',
		C,
		'TEXT(value, format_text)',
		'Formats a value with a number format.',
		2,
		2,
		(args, ctx) => {
			let value = scalar(args[0]);
			if (isError(value)) return value;
			if (typeof value === 'string') value = parseNumberText(value) ?? value;
			if (typeof value === 'boolean') value = value ? 'TRUE' : 'FALSE';
			const format = str(args[1]);
			// Excel's TEXT takes a format of at most 255 characters and returns at most 255.
			if (format.length > MAX_TEXT_RESULT) fail(ERR.VALUE);
			const text = formatValue(value, format, { date1904: ctx.date1904 }).text;
			return text.length > MAX_TEXT_RESULT ? fail(ERR.VALUE) : text;
		},
	),
	spec('VALUE', C, 'VALUE(text)', 'Converts text to a number.', 1, 1, (args) => {
		const v = scalar(args[0]);
		if (typeof v === 'number') return v;
		if (v === null) return 0;
		if (typeof v === 'boolean') fail(ERR.VALUE);
		const parsed = parseNumberText(str(v));
		return parsed === undefined ? fail(ERR.VALUE) : parsed;
	}),
	spec(
		'NUMBERVALUE',
		C,
		'NUMBERVALUE(text, [decimal_separator], [group_separator])',
		'Converts text to a number with given separators.',
		1,
		3,
		(args) => {
			const text = str(args[0]);
			const decimal = (args.length > 1 ? str(args[1]) : '.').charAt(0);
			// An explicitly selected comma decimal uses a dot grouping default.
			const group = (args.length > 2 ? str(args[2]) : decimal === ',' ? '.' : ',').charAt(0);
			return numberValue(text, decimal, group);
		},
	),
	spec(
		'FIXED',
		C,
		'FIXED(number, [decimals], [no_commas])',
		'Formats a number as text with fixed decimals.',
		1,
		3,
		(args) => fixed(num(args[0]), optNum(args, 1, 2), !(args.length > 2 && bool(args[2]))),
	),
	spec(
		'DOLLAR',
		C,
		'DOLLAR(number, [decimals])',
		'Formats a number as currency text.',
		1,
		2,
		(args) => {
			const value = num(args[0]);
			const text = fixed(Math.abs(value), optNum(args, 1, 2), true);
			return value < 0 && text.replace(/[0.,]/g, '') !== '' ? `($${text})` : `$${text}`;
		},
	),
	spec('CHAR', C, 'CHAR(number)', 'The character for a code (Windows-1252).', 1, 1, (args) => {
		const n = int(args[0]);
		if (n < 1 || n > 255) fail(ERR.VALUE);
		return String.fromCharCode(windows1252CodePoint(n));
	}),
	spec('CODE', C, 'CODE(text)', 'The code of the first character (Windows-1252).', 1, 1, (args) => {
		const text = str(args[0]);
		if (text === '') fail(ERR.VALUE);
		const code = text.charCodeAt(0);
		return windows1252HighByte(code) ?? (code <= 255 ? code : 63);
	}),
	spec('UNICHAR', C, 'UNICHAR(number)', 'The Unicode character for a code point.', 1, 1, (args) => {
		const n = int(args[0]);
		if (n < 1 || n > 0x10ffff) fail(ERR.VALUE);
		if (isSurrogate(n)) fail(ERR.NA);
		return String.fromCodePoint(n);
	}),
	spec('UNICODE', C, 'UNICODE(text)', 'The code point of the first character.', 1, 1, (args) => {
		const codePoint = str(args[0]).codePointAt(0);
		// codePointAt combines a valid pair but returns a lone code unit otherwise.
		if (codePoint === undefined || isSurrogate(codePoint)) fail(ERR.VALUE);
		return codePoint;
	}),
	spec('T', C, 'T(value)', 'The text of a value, or empty text.', 1, 1, (args) => {
		const v = scalar(args[0]);
		if (isError(v)) return v;
		return typeof v === 'string' ? v : '';
	}),
];
