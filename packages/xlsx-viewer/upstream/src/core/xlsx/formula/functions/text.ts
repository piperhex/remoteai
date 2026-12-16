import { toNumber, toText } from '../coerce';
import { MAX_CELL_TEXT } from '../operators';
import type { CallContext } from '../context';
import { chargeText, ERR, fail, isError, type Value } from '../values';
import { bool, num, optNum, scalar, spec, str, wildcardRegex } from './helpers';
import type { FunctionSpec } from './types';
import { TEXT_CONVERT } from './text-convert';
import { left, lower, proper, right, upper } from './text-case';

const C = 'Text';
const MAX_TEXT = MAX_CELL_TEXT;
const MAX_LONG_COUNT = 0x7fff_ffff;

/** Reject negative fractional counts before truncating toward zero. */
function textCount(value: number, max = Infinity): number {
	const count = Math.trunc(value);
	return value < 0 || count > max ? fail(ERR.VALUE) : count;
}

/** SUBSTITUTE, REPLACE and REPT refuse a result longer than a cell holds. */
const limit = (text: string): string =>
	text.length > MAX_TEXT ? fail(ERR.VALUE) : chargeText(text);
/** CONCAT and TEXTJOIN report a result longer than a cell holds as `#CALC!`. */
const joined = (text: string): string =>
	text.length > MAX_TEXT ? fail(ERR.CALC) : chargeText(text);

function find(args: Value[], insensitive: boolean): number {
	const needle = str(args[0]);
	const haystack = str(args[1]);
	const start = Math.trunc(optNum(args, 2, 1));
	// Excel truncates before checking the bounds. FIND can start just past the end; SEARCH cannot.
	if (start < 1 || start > haystack.length + (insensitive ? 0 : 1)) fail(ERR.VALUE);
	const from = start - 1;
	if (needle === '') return from + 1;
	if (!insensitive) {
		const at = haystack.indexOf(needle, from);
		return at < 0 ? fail(ERR.VALUE) : at + 1;
	}
	const at = wildcardRegex(needle).search(haystack, from);
	return at < 0 ? fail(ERR.VALUE) : at + 1;
}

/** Every value of the arguments as text, blanks included (ranges are read densely). */
function joinValues(ctx: CallContext, args: Value[]): string[] {
	const out: string[] = [];
	for (const arg of args) {
		for (const v of ctx.toMatrix(arg).flat()) {
			if (isError(v)) fail(v);
			out.push(toText(v));
		}
	}
	return out;
}

export const TEXT_FUNCTIONS: FunctionSpec[] = [
	...TEXT_CONVERT,
	spec('CONCATENATE', C, 'CONCATENATE(text1, [text2], ...)', 'Joins text items.', 1, 255, (args) =>
		chargeText(
			args
				.map((a) => str(a))
				.join('')
				.slice(0, MAX_TEXT),
		),
	),
	spec(
		'CONCAT',
		C,
		'CONCAT(text1, [text2], ...)',
		'Joins text from items and ranges.',
		1,
		255,
		(args, ctx) => joined(joinValues(ctx, args).join('')),
		['any'],
	),
	spec(
		'TEXTJOIN',
		C,
		'TEXTJOIN(delimiter, ignore_empty, text1, ...)',
		'Joins text with a delimiter.',
		3,
		255,
		(args, ctx) => {
			const delimiters = ctx
				.toMatrix(args[0] ?? null)
				.flat()
				.map((d) => toText(d));
			const ignoreEmpty = bool(ctx.toScalar(args[1] ?? null));
			const parts = joinValues(ctx, args.slice(2)).filter((p) => !ignoreEmpty || p !== '');
			let out = '';
			parts.forEach((p, i) => {
				if (i > 0) out += delimiters.length ? delimiters[(i - 1) % delimiters.length] : '';
				out += p;
			});
			return joined(out);
		},
		['any'],
	),
	...(['LEFT', 'LEFTB'] as const).map((name) =>
		spec(name, C, `${name}(text, [num_chars])`, 'The first characters of a text.', 1, 2, (args) => {
			const n = textCount(optNum(args, 1, 1));
			return left(str(args[0]), n);
		}),
	),
	...(['RIGHT', 'RIGHTB'] as const).map((name) =>
		spec(name, C, `${name}(text, [num_chars])`, 'The last characters of a text.', 1, 2, (args) => {
			const n = textCount(optNum(args, 1, 1));
			return right(str(args[0]), n);
		}),
	),
	...(['MID', 'MIDB'] as const).map((name) =>
		spec(
			name,
			C,
			`${name}(text, start_num, num_chars)`,
			'Characters from the middle of a text.',
			3,
			3,
			(args) => {
				const start = Math.trunc(num(args[1]));
				const n = textCount(num(args[2]), MAX_LONG_COUNT);
				if (start < 1) fail(ERR.VALUE);
				return str(args[0]).substr(start - 1, n);
			},
		),
	),
	...(['LEN', 'LENB'] as const).map((name) =>
		spec(
			name,
			C,
			`${name}(text)`,
			'The number of characters in a text.',
			1,
			1,
			(args) => str(args[0]).length,
		),
	),
	spec('LOWER', C, 'LOWER(text)', 'Converts text to lower case.', 1, 1, (args) =>
		lower(str(args[0])),
	),
	spec('UPPER', C, 'UPPER(text)', 'Converts text to upper case.', 1, 1, (args) =>
		upper(str(args[0])),
	),
	spec('PROPER', C, 'PROPER(text)', 'Capitalizes the first letter of each word.', 1, 1, (args) =>
		proper(str(args[0])),
	),
	spec('TRIM', C, 'TRIM(text)', 'Removes extra spaces.', 1, 1, (args) =>
		str(args[0]).replace(/ +/g, ' ').replace(/^ | $/g, ''),
	),
	spec('CLEAN', C, 'CLEAN(text)', 'Removes non-printable characters.', 1, 1, (args) =>
		// eslint-disable-next-line no-control-regex
		str(args[0]).replace(/[\x00-\x1f]/g, ''),
	),
	spec(
		'SUBSTITUTE',
		C,
		'SUBSTITUTE(text, old_text, new_text, [instance_num])',
		'Replaces occurrences of a text.',
		3,
		4,
		(args) => {
			const text = str(args[0]);
			const oldText = str(args[1]);
			const newText = str(args[2]);
			let instance: number | undefined;
			if (args.length >= 4) {
				const occurrence = scalar(args[3]);
				if (typeof occurrence === 'boolean') fail(ERR.VALUE);
				instance = Math.trunc(toNumber(occurrence));
				// Excel rejects the signed 32-bit maximum itself, even with no match.
				if (instance < 1 || instance >= 0x7fff_ffff) fail(ERR.VALUE);
			}
			if (oldText === '') return text;
			if (instance === undefined) return limit(text.split(oldText).join(newText));
			let at = -1;
			for (let i = 0; i < instance; i++) {
				at = text.indexOf(oldText, at + 1);
				if (at < 0) return text;
			}
			return limit(text.slice(0, at) + newText + text.slice(at + oldText.length));
		},
	),
	...(['REPLACE', 'REPLACEB'] as const).map((name) =>
		spec(
			name,
			C,
			`${name}(old_text, start_num, num_chars, new_text)`,
			'Replaces part of a text.',
			4,
			4,
			(args) => {
				const text = str(args[0]);
				const start = Math.trunc(num(args[1]));
				const n = textCount(num(args[2]), MAX_TEXT);
				if (start < 1 || start > MAX_TEXT) fail(ERR.VALUE);
				return limit(text.slice(0, start - 1) + str(args[3]) + text.slice(start - 1 + n));
			},
		),
	),
	...(['FIND', 'FINDB'] as const).map((name) =>
		spec(
			name,
			C,
			`${name}(find_text, within_text, [start_num])`,
			'The position of a text (case-sensitive).',
			2,
			3,
			(args) => find(args, false),
		),
	),
	...(['SEARCH', 'SEARCHB'] as const).map((name) =>
		spec(
			name,
			C,
			`${name}(find_text, within_text, [start_num])`,
			'The position of a text (wildcards, any case).',
			2,
			3,
			(args) => find(args, true),
		),
	),
	spec('REPT', C, 'REPT(text, number_times)', 'Repeats a text.', 2, 2, (args) => {
		const count = num(args[1]);
		const text = str(args[0]);
		const n = textCount(count, MAX_LONG_COUNT);
		if (text.length * n > MAX_TEXT) fail(ERR.VALUE);
		return chargeText(text.repeat(n));
	}),
	spec(
		'EXACT',
		C,
		'EXACT(text1, text2)',
		'Whether two texts are identical (case-sensitive).',
		2,
		2,
		(args) => str(args[0]) === str(args[1]),
	),
];
