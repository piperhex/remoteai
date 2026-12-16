// One cell of a `<sheetData>` row as the scanner in `sheet-data-fast.ts` reads it: three patterns
// from the commonest form to any attribute order, each giving the same `CellText`, and the value
// rules of `readValue` in `sheet-data.ts` for the types the scanner takes.
import { MAX_COL, columnIndex } from '../address';
import { decodeXmlEntities } from '../../xml/lite-doc';
import { cellError, isErrorCode, type Cell } from '../model';
import type { CellContext } from './sheet-data';
import { decodeEscapes } from './xml-util';

export const SPACE = '[ \\t\\r\\n]';
const NAME = '[A-Za-z_][\\w.-]*';
/** Attributes in the one form read here as written: double quotes, no reference, no markup. */
export const ATTRS = `((?:${SPACE}+${NAME}(?::${NAME})?="[^"<>&\\t\\r\\n]*")*)`;
const CELL_TAG = new RegExp(`${SPACE}*<c${ATTRS}${SPACE}*(/?)>`, 'y');
const FORMULA = new RegExp(`${SPACE}*<f${ATTRS}${SPACE}*(?:/>|>([^<]*)</f>)`, 'y');
const VALUE = new RegExp(`${SPACE}*<v(?:${SPACE}*/>|>([^<]*)</v>)`, 'y');
const CELL_CLOSE = new RegExp(`${SPACE}*</c>`, 'y');
const ATTR = new RegExp(`${SPACE}+(${NAME}(?::${NAME})?)="([^"]*)"`, 'g');
const FORMULA_ATTRS = new Set(['t', 'si', 'ref', 'ca']);
/** The commonest cell of all, a value and no formula (a shorter pattern, so a quicker one). */
const PLAIN_CELL =
	/[ \t\r\n]*<c r="([A-Z]{1,3})([1-9]\d{0,6})"(?: s="(\d{1,9})")?(?: t="(s|n|b|e|str)")?><v>([^<&\r]*)<\/v><\/c>/y;
/**
 * A cell as Excel writes it: reference, style, type, then a plain formula or a shared one
 * (`t="shared"`, `ref` and `si` with text, or `t="shared"` and `si` without), then the value.
 */
const CANONICAL_CELL =
	/[ \t\r\n]*<c r="([A-Z]{1,3})([1-9]\d{0,6})"(?: s="(\d{1,9})")?(?: t="(s|n|b|e|str)")?(?:\/>|>(?:<f>([^<]*)<\/f>|<f t="shared"(?: ref="[A-Z]{1,3}[1-9]\d{0,6}(?::[A-Z]{1,3}[1-9]\d{0,6})?")? si="(\d{1,9})"(?:\/>|>([^<]*)<\/f>))?(?:<v>([^<&\r]*)<\/v>)?<\/c>)/y;
const CELL_REF = /^([A-Z]{1,3})([1-9]\d{0,6})$/;

/** Attributes by name, or undefined for a repeated or unexpected one (left to the XML reader). */
export function attributes(
	text: string,
	allowed: (name: string) => boolean,
): Map<string, string> | undefined {
	const out = new Map<string, string>();
	if (!text) return out;
	ATTR.lastIndex = 0;
	for (let match = ATTR.exec(text); match; match = ATTR.exec(text)) {
		const name = match[1] ?? '';
		if (out.has(name) || !allowed(name)) return undefined;
		out.set(name, match[2] ?? '');
	}
	return out;
}

/** `numAttr`: a finite number, else undefined. */
export function num(value: string | undefined): number | undefined {
	if (value === undefined || value.trim() === '') return undefined;
	const n = Number(value);
	return Number.isFinite(n) ? n : undefined;
}

/** `boolAttr` without a fallback. */
export const bool = (value: string | undefined): boolean | undefined =>
	value === undefined ? undefined : value === '1' || value.toLowerCase() === 'true';

export const styleOf = (ctx: CellContext, s: string | undefined): number | undefined => {
	const index = num(s);
	return index === undefined ? undefined : ctx.xfMap[index];
};

/** Element text as the XML reader gives it, or undefined when it would read it differently. */
const text = (raw: string): string | undefined =>
	raw.includes('\r') ? undefined : decodeXmlEntities(raw);

/** `readValue` for the types read here; false for anything else. */
export function readValue(
	ctx: CellContext,
	type: string,
	raw: string | undefined,
	cell: Cell,
): boolean {
	switch (type) {
		case 's': {
			const entry = ctx.sharedStrings[Number(raw)];
			// A missing string is warned about by the XML reader.
			if (!entry) return false;
			cell.value = entry.text;
			if (entry.runs) cell.richText = entry.runs.map((run) => ({ ...run }));
			if (entry.phonetic) cell.phonetic = structuredClone(entry.phonetic);
			return true;
		}
		case 'str':
			if (raw !== undefined) cell.value = decodeEscapes(raw);
			return true;
		case 'b':
			if (raw !== undefined) cell.value = raw.trim() === '1' || raw.trim().toLowerCase() === 'true';
			return true;
		case 'e': {
			const code = (raw ?? '').trim();
			if (raw !== undefined) cell.value = cellError(isErrorCode(code) ? code : '#VALUE!');
			return true;
		}
		case 'n': {
			if (raw === undefined) return true;
			// Blank text reads as 0, so only a 0 needs the blank check.
			const n = Number(raw);
			if (n === 0 && raw.trim() === '') return true;
			cell.value = Number.isFinite(n) ? n : raw;
			return true;
		}
		default:
			return false;
	}
}

/** One cell's markup, read but not yet interpreted (one object, reused for every cell). */
export interface CellText {
	col: number;
	/** The style the `s` attribute names, and the `t` attribute. */
	styleId: number | undefined;
	t: string | undefined;
	/** The `<v>` text, decoded; undefined without one. */
	raw: string | undefined;
	/** The formula's decoded text (undefined without one) and its shared index (`si`). */
	formula: string | undefined;
	si: string | undefined;
	/** Where the cell's markup ends. */
	end: number;
}

/** `text`, skipping the work for the plain text of nearly every cell. */
const decoded = (raw: string): string | undefined =>
	raw.indexOf('&') < 0 && raw.indexOf('\r') < 0 ? raw : text(raw);

/** Reads a cell holding only a value in the form Excel writes it into `out`. */
export function plainCell(
	data: string,
	at: number,
	ctx: CellContext,
	rowText: string,
	out: CellText,
): boolean {
	PLAIN_CELL.lastIndex = at;
	const m = PLAIN_CELL.exec(data);
	if (!m || m[2] !== rowText) return false;
	const col = columnIndex(m[1] ?? '');
	if (col > MAX_COL) return false;
	const s = m[3];
	out.col = col;
	out.styleId = s === undefined ? undefined : ctx.xfMap[Number(s)];
	out.t = m[4];
	out.raw = m[5];
	out.formula = undefined;
	out.si = undefined;
	out.end = PLAIN_CELL.lastIndex;
	return true;
}

/** Reads the cell at `at` in the form Excel writes it (one pattern) into `out`. */
export function canonicalCell(
	data: string,
	at: number,
	ctx: CellContext,
	rowText: string,
	out: CellText,
): boolean {
	CANONICAL_CELL.lastIndex = at;
	const m = CANONICAL_CELL.exec(data);
	if (!m || m[2] !== rowText) return false;
	const col = columnIndex(m[1] ?? '');
	if (col > MAX_COL) return false;
	const si = m[6];
	const fText = m[5] ?? m[7] ?? (si === undefined ? undefined : '');
	const formula = fText === undefined ? undefined : decoded(fText);
	if (fText !== undefined && formula === undefined) return false;
	const s = m[3];
	out.col = col;
	out.styleId = s === undefined ? undefined : ctx.xfMap[Number(s)];
	out.t = m[4];
	// The pattern takes no `&` or carriage return in a value: it needs no decoding.
	out.raw = m[8];
	out.formula = formula;
	out.si = si;
	out.end = CANONICAL_CELL.lastIndex;
	return true;
}

/** Reads the cell at `at`, its attributes in any order, into `out`; false for the XML reader. */
export function anyCell(
	data: string,
	at: number,
	ctx: CellContext,
	row: number,
	out: CellText,
): boolean {
	CELL_TAG.lastIndex = at;
	const tag = CELL_TAG.exec(data);
	if (!tag) return false;
	let end = CELL_TAG.lastIndex;
	const attrs = attributes(tag[1] ?? '', (name) => name === 'r' || name === 's' || name === 't');
	const ref = attrs && CELL_REF.exec(attrs.get('r') ?? '');
	if (!attrs || !ref || Number(ref[2]) - 1 !== row) return false;
	const col = columnIndex(ref[1] ?? '');
	if (col > MAX_COL) return false;
	let formula: string | undefined;
	let si: string | undefined;
	let raw: string | undefined;
	if (!tag[2]) {
		FORMULA.lastIndex = end;
		const f = FORMULA.exec(data);
		if (f) {
			end = FORMULA.lastIndex;
			const fAttrs = attributes(f[1] ?? '', (name) => FORMULA_ATTRS.has(name));
			const kind = fAttrs?.get('t') ?? 'normal';
			formula = text(f[2] ?? '');
			if (!fAttrs || (kind !== 'normal' && kind !== 'shared') || formula === undefined)
				return false;
			if (kind === 'shared') si = fAttrs.get('si') ?? '';
		}
		VALUE.lastIndex = end;
		const v = VALUE.exec(data);
		if (v) {
			end = VALUE.lastIndex;
			raw = text(v[1] ?? '');
			if (raw === undefined) return false;
		}
		CELL_CLOSE.lastIndex = end;
		if (!CELL_CLOSE.test(data)) return false;
		end = CELL_CLOSE.lastIndex;
	}
	out.col = col;
	out.styleId = styleOf(ctx, attrs.get('s'));
	out.t = attrs.get('t');
	out.raw = raw;
	out.formula = formula;
	out.si = si;
	out.end = end;
	return true;
}

export const found: CellText = {
	col: 0,
	styleId: undefined,
	t: undefined,
	raw: undefined,
	formula: undefined,
	si: undefined,
	end: 0,
};
