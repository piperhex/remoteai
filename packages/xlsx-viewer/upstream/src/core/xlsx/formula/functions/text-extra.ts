import { toText } from '../coerce';
import type { CallContext } from '../context';
import { MAX_CELL_TEXT } from '../operators';
import { chargeText, ERR, fail, isError, Matrix, type Scalar, type Value } from '../values';
import { bool, int, num, optNum, scalar, spec, str } from './helpers';
import { TEXT_REGEX_FUNCTIONS } from './text-regex';
import type { FunctionSpec } from './types';

const C = 'Text';

function delimitersOf(ctx: CallContext, value: Value | undefined): string[] {
	if (value === undefined || value === null) return [];
	return ctx
		.toMatrix(value)
		.flat()
		.map((v) => {
			if (isError(v)) fail(v);
			return toText(v);
		});
}

interface DelimiterHit {
	at: number;
	length: number;
	row: boolean;
}

const EXCEL_SIGMA_BREAKS = `\t\n\r !"#$%&'+,-./:;<=>?@[\\]_{|}`;

// Insensitive delimiters keep these measured script characters distinct even
// where JavaScript folds them together. Other string functions are unchanged.
const DELIMITER_CASE_EXCEPTIONS =
	/[\u0130\u03a3\u10a0-\u10cf\u13a0-\u13f5\u1c90-\u1cbf\u1e9e\u2126\u212a\u212b\u2c00-\u2c2f\u2c80-\u2cff\u{10400}-\u{10427}\u{104b0}-\u{104d3}\u{10570}-\u{10595}\u{10c80}-\u{10cb2}\u{118a0}-\u{118bf}\u{16e40}-\u{16e5f}\u{1e900}-\u{1e921}]/u;

// A broad UTF-16 prefilter avoids scanning ordinary text with the full Unicode pattern.
const DELIMITER_CASE_CANDIDATES =
	/[\u0130\u03a3\u10a0-\u1e9e\u2126-\u212b\u2c00-\u2cff\ud801-\ud806\ud81b\ud83a]/;

function foldDelimiterText(text: string): string {
	const lower = text.toLowerCase();
	if (lower === text || !DELIMITER_CASE_CANDIDATES.test(text)) return lower;

	// Reuse the folded slices unless a character such as dotted I changed their width.
	const sameWidth = lower.length === text.length;
	let folded = '';
	let from = 0;
	for (const match of text.matchAll(new RegExp(DELIMITER_CASE_EXCEPTIONS, 'gu'))) {
		const at = match.index;
		const character = match[0];
		folded += sameWidth ? lower.slice(from, at) : text.slice(from, at).toLowerCase();
		if (character === '\u0130') {
			// Keep the original UTF-16 width instead of adding a combining dot.
			folded += 'i';
		} else if (character === '\u03a3') {
			// Excel uses the next character rather than the standard Unicode context rule.
			const next = text[at + 1];
			folded += next === undefined || EXCEL_SIGMA_BREAKS.includes(next) ? '\u03c2' : '\u03c3';
		} else {
			// Keep the matched code point instead of applying the JavaScript case map.
			folded += character;
		}
		from = at + character.length;
	}
	if (from === 0) return lower;
	return folded + (sameWidth ? lower.slice(from) : text.slice(from).toLowerCase());
}

/** Positions of non-overlapping delimiters, in the requested search direction. */
function occurrences(
	text: string,
	delimiters: string[],
	insensitive: boolean,
	{ fromEnd = false, rowDelimiters = [] }: { fromEnd?: boolean; rowDelimiters?: string[] } = {},
): DelimiterHit[] {
	const fold = (value: string) => (insensitive ? foldDelimiterText(value) : value);
	const hay = fold(text);
	const needles: { value: string; row: boolean; next: number | null }[] = [
		...delimiters.map((value) => ({ value: fold(value), row: false, next: null })),
		...rowDelimiters.map((value) => ({ value: fold(value), row: true, next: null })),
	];
	const out: DelimiterHit[] = [];
	let cursor = fromEnd ? hay.length : 0;
	while (true) {
		let best: DelimiterHit | undefined;
		for (const needle of needles) {
			const { value, row } = needle;
			const length = value.length;
			if (length === 0 || (fromEnd && length > cursor)) continue;
			// Keep a future match (or an exhausted search) while advancing past other delimiters.
			if (
				needle.next === null ||
				(needle.next >= 0 && (fromEnd ? needle.next + length > cursor : needle.next < cursor))
			) {
				needle.next = fromEnd
					? hay.lastIndexOf(value, cursor - length)
					: hay.indexOf(value, cursor);
			}
			const at = needle.next;
			if (
				at >= 0 &&
				(!best ||
					(fromEnd ? at > best.at : at < best.at) ||
					// TEXTSPLIT gives the column delimiter priority at the same character.
					(at === best.at && (row === best.row ? length > best.length : !row)))
			) {
				best = { at, length, row };
			}
		}
		if (!best) break;
		out.push(best);
		cursor = fromEnd ? best.at : best.at + best.length;
	}
	return out;
}

function textAround(args: Value[], ctx: CallContext, before: boolean): Value {
	const text = str(args[0]);
	const delimiters = delimitersOf(ctx, args[1]);
	const defaultInstance = ctx.isArgumentOmitted(2);
	const instance = defaultInstance ? 1 : Math.floor(num(args[2]));
	const matchMode = int(args[3]);
	const matchEnd = int(args[4]);
	if (instance === 0 || (matchMode !== 0 && matchMode !== 1) || (matchEnd !== 0 && matchEnd !== 1))
		fail(ERR.VALUE);

	const fromEnd = instance < 0;
	let shortestDelimiter = Infinity;
	for (const delimiter of delimiters)
		shortestDelimiter = Math.min(shortestDelimiter, delimiter.length);
	if (delimiters.length === 0 || shortestDelimiter === 0) {
		// Excel matches at the end for a single UTF-16 code unit, even when searching forward.
		const matchAtEnd = fromEnd || text.length === 1;
		return before === matchAtEnd ? text : '';
	}
	const possibleStarts = text.length - shortestDelimiter + 1;
	const requested = Math.abs(instance);
	if (!defaultInstance && requested > possibleStarts) fail(ERR.VALUE);

	const found =
		possibleStarts > 0 ? occurrences(text, delimiters, matchMode === 1, { fromEnd }) : [];
	if (matchEnd === 1 && possibleStarts > 0)
		found.push({ at: fromEnd ? 0 : text.length, length: 0, row: false });
	const hit = found[requested - 1];
	if (!hit) return ctx.isArgumentOmitted(5) ? ERR.NA : str(args[5]);
	return before ? text.slice(0, hit.at) : text.slice(hit.at + hit.length);
}

function splitText(
	text: string,
	colDelimiters: string[],
	rowDelimiters: string[],
	insensitive: boolean,
	ignoreEmpty: boolean,
): string[][] {
	const rows: string[][] = [];
	let row: string[] = [];
	let last = 0;
	const addCell = (end: number) => {
		if (!ignoreEmpty || end > last) row.push(text.slice(last, end));
	};
	for (const hit of occurrences(text, colDelimiters, insensitive, { rowDelimiters })) {
		addCell(hit.at);
		if (hit.row) {
			if (row.length > 0) rows.push(row);
			row = [];
		}
		last = hit.at + hit.length;
	}
	addCell(text.length);
	if (row.length > 0) rows.push(row);
	return rows;
}

function valueToText(value: Scalar, strict: boolean): string {
	if (isError(value)) return value.error;
	if (typeof value === 'string') return strict ? `"${value.replace(/"/g, '""')}"` : value;
	return toText(value);
}

export const TEXT_EXTRA_FUNCTIONS: FunctionSpec[] = [
	...TEXT_REGEX_FUNCTIONS,
	spec(
		'TEXTBEFORE',
		C,
		'TEXTBEFORE(text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found])',
		'The text before a delimiter.',
		2,
		6,
		(args, ctx) => textAround(args, ctx, true),
		['value', 'any', 'value'],
	),
	spec(
		'TEXTAFTER',
		C,
		'TEXTAFTER(text, delimiter, [instance_num], [match_mode], [match_end], [if_not_found])',
		'The text after a delimiter.',
		2,
		6,
		(args, ctx) => textAround(args, ctx, false),
		['value', 'any', 'value'],
	),
	spec(
		'TEXTSPLIT',
		C,
		'TEXTSPLIT(text, col_delimiter, [row_delimiter], [ignore_empty], [match_mode], [pad_with])',
		'Splits text into an array.',
		2,
		6,
		(args, ctx) => {
			const text = str(ctx.toScalar(args[0] ?? null));
			const colDelims = delimitersOf(ctx, args[1]);
			const rowDelims = delimitersOf(ctx, args[2]);
			const ignoreEmpty = bool(ctx.toScalar(args[3] ?? null));
			const matchMode = int(ctx.toScalar(args[4] ?? null));
			const pad: Scalar = args.length > 5 ? ctx.toScalar(args[5] ?? null) : ERR.NA;
			if (
				text === '' ||
				(colDelims.length === 0 && rowDelims.length === 0) ||
				colDelims.includes('') ||
				rowDelims.includes('') ||
				(matchMode !== 0 && matchMode !== 1)
			)
				fail(ERR.VALUE);
			const rows = splitText(text, colDelims, rowDelims, matchMode === 1, ignoreEmpty);
			if (rows.length === 0) fail(ERR.CALC);
			const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
			return Matrix.build(rows.length, width, (r, c) => rows[r]?.[c] ?? pad);
		},
		['any'],
	),
	spec('VALUETOTEXT', C, 'VALUETOTEXT(value, [format])', 'Text for any value.', 1, 2, (args) =>
		valueToText(scalar(args[0]), optNum(args, 1, 0) === 1),
	),
	spec(
		'ARRAYTOTEXT',
		C,
		'ARRAYTOTEXT(array, [format])',
		'Text for an array.',
		1,
		2,
		(args, ctx) => {
			const strict = args.length > 1 && optNum([ctx.toScalar(args[1] ?? null)], 0, 0) === 1;
			const m = ctx.toMatrix(args[0] ?? null);
			const text = strict
				? `{${m.data.map((row) => row.map((v) => valueToText(v, true)).join(',')).join(';')}}`
				: m
						.flat()
						.map((v) => valueToText(v, false))
						.join(', ');
			// Longer than a cell holds is #CALC!, as CONCAT and TEXTJOIN report it.
			return text.length > MAX_CELL_TEXT ? fail(ERR.CALC) : chargeText(text);
		},
		['any'],
	),
];
