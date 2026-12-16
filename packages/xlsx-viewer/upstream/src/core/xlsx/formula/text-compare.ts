// How Excel compares text, established against Excel (see __fixtures__/excel-p4-cases.txt). Two
// rules apply, depending on the function:
//
// - Linguistic (the comparison operators, criteria such as COUNTIF, XMATCH, XLOOKUP, UNIQUE, SORT,
//   SWITCH): case-insensitive and accent-, width- and kana-sensitive. "ß" equals "ss", "æ" "ae",
//   "œ" "oe", a ligature its letters ("ﬁ" is "fi") and final sigma sigma. Hyphens and apostrophes
//   only break ties ("coop" < "co-op"), symbols sort before digits and digits before letters.
// - Character by character (MATCH, VLOOKUP, HLOOKUP, wildcards, SEARCH): each character matches
//   its simple case folding, so "ẞ" is "ß" and "ς" is "σ", but "ß" is not "ss".

import {
	SYMBOL_INDEX,
	IGNORABLE,
	IGNORABLE_KIND,
	NEAR_LETTER,
	MARK_WEIGHT,
	DOTLESS,
	VARIANT_MARK,
	SUBSCRIPT_MARK,
	SYMBOL,
	DIGIT,
	LETTER,
	UNLISTED_SYMBOL,
	OTHER_LETTER,
	ASCII_WEIGHT,
	EXPANSIONS,
	MARK,
	FORMAT,
	NUMERAL,
	FRACTION,
	NUMERAL_ONLY,
	SYMBOLIC,
	isAllAscii,
} from './text-weights';

/** Which of the two rules a lookup compares text by. */
export type TextRule = 'chars' | 'linguistic';

/** The text two values must share to be equal under `rule`. */
export const ruleKey = (text: string, rule: TextRule): string =>
	rule === 'chars' ? foldText(text) : textKey(text);

/** Folded code units outside ASCII, as met: at most one entry per code unit. */
const FOLDED = new Map<string, string>();

/**
 * The simple case folding of one UTF-16 code unit, which never changes the length: "ẞ" is "ß",
 * "ς" and "Σ" are "σ", "ß" and "ı" stay as they are.
 */
export function foldChar(ch: string): string {
	const code = ch.charCodeAt(0);
	if (code < 0x80) return code >= 0x41 && code <= 0x5a ? String.fromCharCode(code + 32) : ch;
	let folded = FOLDED.get(ch);
	if (folded === undefined) {
		const upper = ch.toUpperCase();
		const lower = (upper.length === ch.length ? upper : ch).toLowerCase();
		folded = ch === 'ı' || lower.length !== ch.length ? ch : lower;
		FOLDED.set(ch, folded);
	}
	return folded;
}

/** {@link foldChar} applied to every code unit: what character-by-character matching compares. */
export function foldText(text: string): string {
	if (isAllAscii(text)) return text.toLowerCase();
	let out = '';
	for (let i = 0; i < text.length; i++) out += foldChar(text[i] as string);
	return out;
}

/**
 * The text decomposed (accents become marks), except the symbols that Excel orders as one
 * character although they are a symbol and the combining long solidus (not equal, arrows crossed).
 */
function decompose(text: string): string {
	const nfd = text.normalize('NFD');
	if (!nfd.includes('̸')) return nfd;
	let out = '';
	for (const ch of text) out += SYMBOL_INDEX.has(ch) ? ch : ch.normalize('NFD');
	return out;
}

/** Circled and superscript forms are equal to one another, subscripts only to subscripts (measured). */
const formMark = (ch: string): string => {
	const code = ch.codePointAt(0) ?? 0;
	return code >= 0x2080 && code <= 0x209c ? SUBSCRIPT_MARK : VARIANT_MARK;
};

/** The linguistic expansion of a (case-folded) character, and whether it is a form of its letters. */
function expansionOf(ch: string): { text: string; form: boolean } | undefined {
	const known = EXPANSIONS.get(ch);
	if (known !== undefined) return { text: known, form: false };
	if (ch.charCodeAt(0) < 0x80 || SYMBOL_INDEX.has(ch) || IGNORABLE.includes(ch)) return undefined;
	if (NUMERAL_ONLY.test(ch) || NEAR_LETTER.has(ch)) return undefined;
	// Compatibility forms that spell out ASCII (trade mark sign, per-cent forms, squared units) sort
	// as that text but are not equal to it.
	const compat = ch.normalize('NFKC');
	return compat.length > 1 && isAllAscii(compat)
		? { text: compat.toLowerCase(), form: true }
		: undefined;
}

/** Linguistic form: folded, decomposed (accents become marks) and expanded. */
function linguisticForm(text: string): string {
	let out = '';
	for (const raw of decompose(text)) {
		if (FORMAT.test(raw) && !IGNORABLE.includes(raw)) continue;
		const ch = raw.length === 1 && raw !== 'µ' && !MARK.test(raw) ? foldChar(raw) : raw;
		const expansion = expansionOf(ch);
		if (expansion) {
			out += (expansion.form ? VARIANT_MARK : '') + expansion.text;
			continue;
		}
		const { base, variant } = primaryChar(ch);
		// Circled and superscript forms are equal to one another (Excel: "①" = "¹"), not to the digit.
		out += variant === 2 ? formMark(ch) + base : ch;
	}
	return out;
}

/**
 * A key that two texts share exactly when the linguistic comparison finds them equal, for
 * hashing (criteria indexes, UNIQUE).
 */
export function textKey(text: string): string {
	return isAllAscii(text) ? text.toLowerCase() : linguisticForm(text);
}

/**
 * The character a width, circled or superscript form, or a kana, stands for, which sorts with it:
 * a variant sorts after it (1 full-width, 2 circled and superscript), a katakana before the
 * hiragana and a half-width katakana before the katakana.
 */
function primaryChar(ch: string): { base: string; variant: number } {
	const code = ch.codePointAt(0) ?? 0;
	if (code >= 0x30a1 && code <= 0x30f6)
		return { base: String.fromCharCode(code - 0x60), variant: -1 };
	if (code < 0x80 || NUMERAL_ONLY.test(ch)) return { base: ch, variant: 0 };
	const compat = ch.normalize('NFKC');
	if (compat === ch || compat.length !== 1) return { base: ch, variant: 0 };
	const kana = compat.charCodeAt(0);
	if (kana >= 0x30a1 && kana <= 0x30f6 && code >= 0xff66 && code <= 0xff9f)
		return { base: String.fromCharCode(kana - 0x60), variant: -2 };
	return kana < 0x80
		? { base: foldChar(compat), variant: code >= 0xff01 && code <= 0xff5e ? 1 : 2 }
		: { base: ch, variant: 0 };
}

function weightOf(ch: string): number {
	const code = ch.codePointAt(0) ?? 0;
	if (code < 0x80) return ASCII_WEIGHT[code] ?? code;
	if (IGNORABLE.includes(ch)) return -1;
	const listed = SYMBOL_INDEX.get(ch);
	if (listed !== undefined) return SYMBOL + listed;
	if (FRACTION.test(ch)) return DIGIT + 0x30 + 0.5 + code / 0x1_0000;
	if (code === 0x3007) return DIGIT + 0x30 + 0.1;
	if (code === 0x221e) return DIGIT + 0x3a;
	if (NUMERAL.test(ch)) return DIGIT + 0x40 + code / 0x2_0000;
	if (SYMBOLIC.test(ch)) return UNLISTED_SYMBOL + code / 0x2_0000;
	// Kana sort after Armenian and before Hebrew, in the order of the hiragana block.
	if (code >= 0x3041 && code <= 0x3096) return OTHER_LETTER + 0x58a + (code - 0x3041) / 0x100;
	return OTHER_LETTER + code;
}

/** A combining mark's weight among the accents; unlisted marks come last, by full code point. */
const markChar = (ch: string): string => {
	const code = ch.codePointAt(0) ?? 0;
	const weight = MARK_WEIGHT.get(code);
	if (weight !== undefined) return String.fromCharCode(weight);
	return String.fromCharCode(0x400 + (code >> 16), code & 0xffff);
};

/** Each level of a linguistic comparison, most significant first. */
interface Levels {
	primary: number[];
	/** The accents after each primary character. */
	marks: string[];
	/** Hyphens, apostrophes and dashes: their distance from the end, in primary characters, and kind. */
	ignorable: number[];
	/** Width, circled and kana forms by position. */
	variant: number[];
	/** 1 for each upper-case primary character, 0 lower (compared only by a case-sensitive sort). */
	upper: number[];
}

/** Recent texts' levels: a sort or a binary search compares the same texts many times. */
const LEVELS = new Map<string, Levels>();
const MAX_CACHED_LEVELS = 50_000;

function levels(text: string): Levels {
	let out = LEVELS.get(text);
	if (out) return out;
	if (LEVELS.size >= MAX_CACHED_LEVELS) LEVELS.clear();
	out = computeLevels(text);
	LEVELS.set(text, out);
	return out;
}

function computeLevels(text: string): Levels {
	const out: Levels = { primary: [], marks: [], ignorable: [], variant: [], upper: [] };
	const found: { at: number; kind: number }[] = [];
	for (const raw of decompose(text)) {
		if (FORMAT.test(raw) && !IGNORABLE.includes(raw)) continue;
		// Final sigma sorts between the lower and the upper case sigma (measured).
		const upper = raw === raw.toLowerCase() ? (raw === 'ς' ? 0.5 : 0) : 1;
		// The micro sign is a symbol here, not the Greek mu it folds to.
		const folded = raw.length === 1 && raw !== 'µ' && !MARK.test(raw) ? foldChar(raw) : raw;
		const expansion = expansionOf(folded);
		for (const ch of expansion?.text ?? folded) {
			if (MARK.test(ch)) {
				const last = out.marks.length - 1;
				if (last >= 0) out.marks[last] += markChar(ch);
				continue;
			}
			if (ch === 'ı') {
				// The dotless i is an i that sorts before every accented one.
				out.primary.push(weightOf('i'));
				out.marks.push(DOTLESS);
				out.variant.push(0);
				out.upper.push(upper);
				continue;
			}
			const near = NEAR_LETTER.get(ch);
			if (near) {
				out.primary.push(LETTER + near[0].charCodeAt(0), LETTER + 0x60 + near[1]);
				out.marks.push('', '');
				out.variant.push(0, 0);
				out.upper.push(upper, upper);
				continue;
			}
			const { base, variant } = primaryChar(ch);
			const weight = weightOf(base);
			if (weight < 0) {
				found.push({ at: out.primary.length, kind: IGNORABLE_KIND.get(ch) ?? 0 });
				continue;
			}
			out.primary.push(weight);
			out.marks.push('');
			out.variant.push(expansion?.form ? 2 : variant);
			out.upper.push(upper);
		}
	}
	// Among texts that differ only by these, the one whose mark is nearer the end comes first.
	for (const { at, kind } of found) out.ignorable.push((out.primary.length - at) * 16 + kind);
	return out;
}

function compareLists<T>(a: readonly T[], b: readonly T[]): number {
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) {
		const x = a[i] as T;
		const y = b[i] as T;
		if (x !== y) return x < y ? -1 : 1;
	}
	return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

const isAscii = (code: number): boolean => code < 0x80;

/** Local alias: a binding imported from another module is slower to read in a hot loop. */
const ASCII = ASCII_WEIGHT;

/**
 * The primary level over the ASCII prefix of both texts, without allocating: the order when that
 * prefix decides it, 0 when both texts are ASCII and tie, undefined when a character outside ASCII
 * is reached first (accents, expansions and other scripts need the full comparison).
 */
function compareAsciiPrefix(a: string, b: string): number | undefined {
	let i = 0;
	let j = 0;
	for (;;) {
		while (i < a.length && isAscii(a.charCodeAt(i)) && (ASCII[a.charCodeAt(i)] as number) < 0) i++;
		while (j < b.length && isAscii(b.charCodeAt(j)) && (ASCII[b.charCodeAt(j)] as number) < 0) j++;
		if ((i < a.length && !isAscii(a.charCodeAt(i))) || (j < b.length && !isAscii(b.charCodeAt(j))))
			return undefined;
		if (i >= a.length || j >= b.length) break;
		const wa = ASCII[a.charCodeAt(i)] as number;
		const wb = ASCII[b.charCodeAt(j)] as number;
		if (wa !== wb) return wa < wb ? -1 : 1;
		i++;
		j++;
	}
	if (i < a.length) return 1;
	if (j < b.length) return -1;
	return 0;
}

/**
 * Excel's linguistic order of two texts: negative, 0 or positive. Case-insensitive, as formulas
 * and Data > Sort compare; `caseSensitive` (Sort's "Case sensitive" option) puts lower case first
 * between texts the letters and accents of which are equal, before width forms and hyphens break
 * the tie.
 */
export function compareText(a: string, b: string, caseSensitive = false): number {
	if (a === b) return 0;
	const prefix = compareAsciiPrefix(a, b);
	if (prefix) return prefix;
	if (prefix === 0 && !caseSensitive && a.toLowerCase() === b.toLowerCase()) return 0;
	const la = levels(a);
	const lb = levels(b);
	return (
		compareLists(la.primary, lb.primary) ||
		compareLists(la.marks, lb.marks) ||
		(caseSensitive ? compareLists(la.upper, lb.upper) : 0) ||
		compareLists(la.variant, lb.variant) ||
		compareLists(la.ignorable, lb.ignorable)
	);
}
