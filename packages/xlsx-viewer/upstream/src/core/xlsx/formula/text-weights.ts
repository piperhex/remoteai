// Constants and character classes of the linguistic text comparison (see text-compare.ts).
import {
	EXPANSION_PAIRS,
	IGNORABLE_HEX,
	MARK_ORDER_HEX,
	NEAR_LETTERS,
	SYMBOL_ORDER_HEX,
} from './text-order-tables';

export const fromHex = (hex: string): string[] =>
	hex.split(' ').map((code) => String.fromCodePoint(parseInt(code, 16)));

/** Excel's order of the symbols it was measured on (the ASCII ones among them), the space lowest. */
export const SYMBOL_INDEX = new Map(fromHex(SYMBOL_ORDER_HEX).map((ch, i) => [ch, i] as const));
/** Hyphens, apostrophes and dashes (and the soft hyphen), by tie-break rank. */
export const IGNORABLE = fromHex(IGNORABLE_HEX).join('');
export const IGNORABLE_KIND = new Map(fromHex(IGNORABLE_HEX).map((ch, i) => [ch, i] as const));
export const NEAR_LETTER = new Map(
	NEAR_LETTERS.map(([ch, base, step]) => [ch, [base, step]] as const),
);
/** Weight of each combining mark among the others; 0 is the dotless i's. */
export const MARK_WEIGHT = new Map(
	MARK_ORDER_HEX.split(' ').map((hex, i) => [parseInt(hex, 16), i + 1] as const),
);
/** The mark weight that follows a plain letter and precedes every accent (dotless i). */
export const DOTLESS = String.fromCharCode(0);
/** Stands before a form that sorts as another character but is not equal to it, in a key. */
export const VARIANT_MARK = String.fromCharCode(0xe002);
export const SUBSCRIPT_MARK = String.fromCharCode(0xe003);

export const SYMBOL = 0x100;
export const DIGIT = 0x1000;
export const LETTER = 0x2000;
/** Symbols outside the measured table: after it, before the digits, by code point. */
export const UNLISTED_SYMBOL = SYMBOL + 0x400;
export const OTHER_LETTER = 0x20_0000;

/** Primary weight of each ASCII code unit (folded), `-1` for the ignorable ones. */
export const ASCII_WEIGHT = new Int32Array(128);
for (let code = 0; code < 128; code++) {
	const ch = String.fromCharCode(code);
	const lower = ch.toLowerCase().charCodeAt(0);
	if (IGNORABLE.includes(ch)) ASCII_WEIGHT[code] = -1;
	else if (code >= 0x30 && code <= 0x39) ASCII_WEIGHT[code] = DIGIT + code;
	else if (lower >= 0x61 && lower <= 0x7a) ASCII_WEIGHT[code] = LETTER + lower;
	else {
		const at = SYMBOL_INDEX.get(ch);
		ASCII_WEIGHT[code] = at === undefined ? code : SYMBOL + at;
	}
}

/** Expansions a linguistic comparison makes, after case folding. */
export const EXPANSIONS: ReadonlyMap<string, string> = new Map(EXPANSION_PAIRS);

export const MARK = /\p{M}/u;
/** Format characters (joiners and the like): no weight, equal to their absence. */
export const FORMAT = /\p{Cf}/u;
/** Numbers with no digit form (fractions, Roman numerals): after the digits, before the letters. */
export const NUMERAL = /[\p{Nl}\p{No}]/u;
export const FRACTION = /[\u00bc-\u00be\u2150-\u215f]/;
export const NUMERAL_ONLY = /\p{Nl}/u;
export const SYMBOLIC = /[\p{P}\p{S}\p{Z}\p{C}]/u;

export function isAllAscii(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		if (text.charCodeAt(i) >= 0x80) return false;
	}
	return true;
}
