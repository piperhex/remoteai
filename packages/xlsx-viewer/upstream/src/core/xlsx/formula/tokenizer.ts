import { FormulaError, type RefSpec, type SheetPrefix } from './ast';
import {
	NAME_AT,
	isNameStartCode,
	NUMBER_AT,
	OPERATORS,
	matchAt,
	matchError,
	readBrackets,
	readPrefix,
	readReference,
	numberLiteral,
} from './lexemes';

export { numberLiteral, readReference } from './lexemes';

export type TokenKind =
	| 'number'
	| 'string'
	| 'bool'
	| 'error'
	| 'ref'
	| 'name'
	| 'func'
	| 'structured'
	| 'field'
	| 'op'
	| 'open'
	| 'close'
	| 'comma'
	| 'semicolon'
	| 'lbrace'
	| 'rbrace'
	| 'ws';

/** A lexical token. `text` is the exact source slice, so joining every token's text round-trips. */
export interface Token {
	kind: TokenKind;
	text: string;
	start: number;
	/** Number value, unescaped string, boolean, error code, or name / function / table name. */
	value?: number | string | boolean;
	prefix?: SheetPrefix;
	/** Parsed reference (`ref` tokens); absent for `#REF!`. */
	ref?: RefSpec;
	/** `A1#` spill reference. */
	spill?: boolean;
}

const SINGLE: Partial<Record<string, TokenKind>> = {
	'(': 'open',
	')': 'close',
	',': 'comma',
	';': 'semicolon',
	'{': 'lbrace',
	'}': 'rbrace',
};
const BOOK_INDEX = /\[\d+\]/y;
const isSpace = (code: number): boolean => code === 32 || code === 9 || code === 13 || code === 10;
const isDigit = (code: number): boolean => code >= 48 && code <= 57;

/** Splits a formula (with or without its leading `=`) into tokens, whitespace included. */
export function tokenize(formula: string, readRef = readReference): Token[] {
	const source = formula;
	const tokens: Token[] = [];
	let i = source.startsWith('=') ? 1 : 0;
	if (i === 1) tokens.push({ kind: 'ws', text: '=', start: 0 });
	const push = (token: Token): void => {
		tokens.push(token);
		i = token.start + token.text.length;
	};
	while (i < source.length) {
		const ch = source[i] ?? '';
		const code = source.charCodeAt(i);
		const start = i;
		if (isSpace(code)) {
			let j = i + 1;
			while (j < source.length && isSpace(source.charCodeAt(j))) j++;
			push({ kind: 'ws', text: source.slice(i, j), start });
			continue;
		}
		if (ch === '"') {
			let j = i + 1;
			let value = '';
			for (;;) {
				const quote = source.indexOf('"', j);
				if (quote < 0) throw new FormulaError('Unterminated string', start);
				value += source.slice(j, quote);
				if (source[quote + 1] === '"') {
					value += '"';
					j = quote + 2;
					continue;
				}
				j = quote;
				break;
			}
			push({ kind: 'string', text: source.slice(start, j + 1), start, value });
			continue;
		}
		if (ch === '#') {
			const code = matchError(source, i);
			if (!code) throw new FormulaError(`Unexpected '#'`, start);
			push({
				kind: code === '#REF!' ? 'ref' : 'error',
				text: source.slice(i, i + code.length),
				start,
				value: code,
			});
			continue;
		}
		const kind = SINGLE[ch];
		if (kind) {
			push({ kind, text: ch, start });
			continue;
		}
		if (ch === '[' && !matchAt(BOOK_INDEX, source, i)) {
			const length = readBrackets(source, i);
			push({ kind: 'structured', text: source.slice(i, i + length), start, value: '' });
			continue;
		}
		const previous = tokens[tokens.length - 1];
		if (ch === '.' && (previous?.kind === 'ref' || previous?.kind === 'structured')) {
			const field = readField(source, start);
			if (field) {
				push(field);
				continue;
			}
		}
		const nameStart = isNameStartCode(code);
		const prefixed = ch === "'" || ch === '[' || nameStart || isDigit(code);
		if (prefixed) {
			const prefix = readPrefix(source, i);
			if (prefix) {
				push(readAfterPrefix(source, i + prefix.length, start, prefix.prefix, readRef));
				continue;
			}
			if (ch === "'" || ch === '[') throw new FormulaError('Malformed sheet reference', start);
		}
		const numeric = isDigit(code) || ch === '.';
		if (numeric || ch === '$' || nameStart) {
			const ref = readRef(source, i, true);
			if (ref) {
				push(refToken(source, start, i + ref.length, ref.ref, undefined));
				continue;
			}
			if (numeric) {
				const m = matchAt(NUMBER_AT, source, i);
				if (!m) throw new FormulaError(`Unexpected '${ch}'`, start);
				push({ kind: 'number', text: m[0], start, value: numberLiteral(m[0]) });
				continue;
			}
			if (ch !== '$') {
				push(readName(source, i, start, undefined));
				continue;
			}
		}
		const op = OPERATORS.find((o) => source.startsWith(o, i));
		if (op) {
			push({ kind: 'op', text: op, start });
			continue;
		}
		throw new FormulaError(`Unexpected character '${ch}'`, start);
	}
	return tokens;
}

function readField(source: string, start: number): Token | undefined {
	const at = start + 1;
	if (source[at] === '[') {
		const end = at + readBrackets(source, at);
		const value = source.slice(at + 1, end - 1).replace(/'(['[\]#@])/g, '$1');
		return { kind: 'field', text: source.slice(start, end), start, value };
	}
	const name = matchAt(NAME_AT, source, at)?.[0];
	if (name) return { kind: 'field', text: `.${name}`, start, value: name };
	return undefined;
}

function refToken(
	source: string,
	start: number,
	end: number,
	ref: RefSpec,
	prefix: SheetPrefix | undefined,
): Token {
	let stop = end;
	let spill = false;
	if (ref.kind === 'cell' && source[end] === '#' && !matchError(source, end)) {
		spill = true;
		stop = end + 1;
	}
	const token: Token = { kind: 'ref', text: source.slice(start, stop), start, ref };
	if (prefix) token.prefix = prefix;
	if (spill) token.spill = true;
	return token;
}

function readAfterPrefix(
	source: string,
	at: number,
	start: number,
	prefix: SheetPrefix,
	readRef: typeof readReference,
): Token {
	if (source.slice(at, at + 5).toUpperCase() === '#REF!') {
		return { kind: 'ref', text: source.slice(start, at + 5), start, prefix };
	}
	const ref = readRef(source, at, true);
	if (ref) return refToken(source, start, at + ref.length, ref.ref, prefix);
	if (at < source.length && isNameStartCode(source.charCodeAt(at)))
		return readName(source, at, start, prefix);
	throw new FormulaError('Invalid reference after sheet name', at);
}

function readName(
	source: string,
	at: number,
	start: number,
	prefix: SheetPrefix | undefined,
): Token {
	const m = matchAt(NAME_AT, source, at);
	if (!m) throw new FormulaError('Invalid name', at);
	const name = m[0];
	let end = at + name.length;
	if (source[end] === '[' && !prefix) {
		end += readBrackets(source, end);
		return { kind: 'structured', text: source.slice(start, end), start, value: name };
	}
	if (source[end] === '(') {
		return {
			kind: 'func',
			text: source.slice(start, end),
			start,
			value: name,
			...(prefix ? { prefix } : {}),
		};
	}
	const upper = name.toUpperCase();
	if (!prefix && (upper === 'TRUE' || upper === 'FALSE')) {
		return { kind: 'bool', text: name, start, value: upper === 'TRUE' };
	}
	const token: Token = { kind: 'name', text: source.slice(start, end), start, value: name };
	if (prefix) token.prefix = prefix;
	return token;
}

/** Reassembles tokens into formula text. */
export const joinTokens = (tokens: readonly Token[]): string => tokens.map((t) => t.text).join('');
