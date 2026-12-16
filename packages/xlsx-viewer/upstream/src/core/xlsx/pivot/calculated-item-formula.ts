// Formulas of calculated items: references to items of the item's own field, written as Excel
// stores them (`Region[East]`, `'Sales Region'['North East']`) or, as typed in the Insert
// Calculated Item dialog, by the bare item name (`East`, `'North East'`). Other fields, positional
// references (`Region[-1]`), cells and names are refused.
import { FormulaError, normalizeLocalName, type FormulaAst } from '../formula/ast';
import { parseFormula } from '../formula/parser';
import { pivotFormulaNames } from './formula-fields';

/** A parsed calculated item: its syntax tree and the item each placeholder name reads. */
export interface CalculatedItemFormula {
	ast: FormulaAst;
	/** Upper-case placeholder name to the item name, as written. */
	refs: Map<string, string>;
	/** The formula with every reference written `Field[Item]`, as Excel stores it. */
	canonical: string;
}

const PLACEHOLDER = '__PIVOTITEM';
const MAX_FORMULA = 8192;
const SIMPLE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const NUMBER = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?/;
const NAME_START = /[A-Za-z_À-￿]/;
const NAME_PART = /[A-Za-z0-9_.À-￿]/;

const quote = (text: string) => `'${text.replaceAll("'", "''")}'`;

/** A field or item as a formula writes it: quoted unless it reads as a plain name or number. */
export function calculatedItemReference(field: string, item: string): string {
	const name = SIMPLE.test(field) ? field : quote(field);
	return `${name}[${SIMPLE.test(item) || /^\d+(?:\.\d+)?$/.test(item) ? item : quote(item)}]`;
}

/** The quoted text opening at `start`, with doubled quotes undone, and the closing quote's index. */
function quoted(text: string, start: number): [string, number] {
	let value = '';
	for (let i = start + 1; i < text.length; i++) {
		if (text[i] !== "'") value += text[i];
		else if (text[i + 1] === "'") {
			value += "'";
			i++;
		} else return [value, i];
	}
	throw new FormulaError('Unterminated name');
}

const cache = new Map<string, CalculatedItemFormula | null>();

/**
 * Parses the formula of a calculated item of `field`. `items` are the names a bare reference may
 * use (the field's items and calculated items); a bracketed reference may name any item, and an
 * item missing from the field evaluates to `#REF!`. Null when Excel could not store the formula.
 */
export function compileCalculatedItem(
	formula: string,
	field: string,
	items: readonly string[],
): CalculatedItemFormula | null {
	const key = `${field}\u0001${items.join('\u0000')}\u0001${formula}`;
	if (cache.has(key)) return cache.get(key)!;
	let compiled: CalculatedItemFormula | null = null;
	try {
		compiled = compile(formula, field, items);
	} catch {
		compiled = null;
	}
	if (cache.size > 256) cache.clear();
	cache.set(key, compiled);
	return compiled;
}

function compile(
	formula: string,
	field: string,
	items: readonly string[],
): CalculatedItemFormula | null {
	const text = formula.replace(/^=/, '');
	if (!text.trim() || text.length > MAX_FORMULA) return null;
	const known = new Map(items.map((item) => [item.toLowerCase(), item]));
	const refs = new Map<string, string>();
	let out = '';
	let canonical = '';
	const reference = (item: string) => {
		const name = `${PLACEHOLDER}${refs.size}`;
		refs.set(normalizeLocalName(name), item);
		out += name;
		canonical += calculatedItemReference(field, item);
	};
	const copy = (part: string) => {
		out += part;
		canonical += part;
	};
	/** The item of a `[...]` reference opening at `start`, and the index of its `]`. */
	const bracket = (start: number): [string, number] => {
		if (text[start + 1] === "'") {
			const [item, end] = quoted(text, start + 1);
			if (text[end + 1] !== ']') throw new FormulaError('Invalid item reference');
			return [item, end + 1];
		}
		const end = text.indexOf(']', start);
		const item = end < 0 ? '' : text.slice(start + 1, end).trim();
		if (!item || /^[+-]?\d+$/.test(item)) throw new FormulaError('Invalid item reference');
		return [item, end];
	};
	const sameField = (name: string) => {
		if (name.toLowerCase() !== field.toLowerCase())
			throw new FormulaError('Calculated items read their own field');
	};
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (ch === '"') {
			let close = text.indexOf('"', i + 1);
			while (close !== -1 && text[close + 1] === '"') close = text.indexOf('"', close + 2);
			if (close === -1) throw new FormulaError('Unterminated string');
			copy(text.slice(i, close + 1));
			i = close;
		} else if (ch === "'") {
			const [name, end] = quoted(text, i);
			if (text[end + 1] === '[') {
				sameField(name);
				const [item, close] = bracket(end + 1);
				reference(item);
				i = close;
			} else {
				reference(name);
				i = end;
			}
		} else if (/\d/.test(ch) || (ch === '.' && /\d/.test(text[i + 1] ?? ''))) {
			const number = NUMBER.exec(text.slice(i))![0];
			copy(number);
			i += number.length - 1;
		} else if (NAME_START.test(ch)) {
			let end = i;
			while (end < text.length && NAME_PART.test(text[end]!)) end++;
			const name = text.slice(i, end);
			if (text[end] === '[') {
				sameField(name);
				const [item, close] = bracket(end);
				reference(item);
				i = close;
				continue;
			}
			const item = text[end] === '(' ? undefined : known.get(name.toLowerCase());
			if (item !== undefined) reference(item);
			else copy(name);
			i = end - 1;
		} else if (ch === '[' || ch === ']') {
			throw new FormulaError('Unsupported calculated item syntax');
		} else copy(ch);
	}
	const ast = parseFormula(out);
	const names = pivotFormulaNames(ast);
	if (!names || names.some((name) => !refs.has(normalizeLocalName(name)))) return null;
	return { ast, refs, canonical };
}
