import { symbolCharToUnicode, symbolTextToUnicode } from './symbol-fonts';
import { isSymbolEncodedFont } from './symbol-font-names';

export { SYMBOL_FALLBACK_FAMILY } from './symbol-font-names';

/**
 * How text in Office's symbol-encoded fonts (Symbol, Wingdings, Webdings) is drawn where the font
 * is missing, shared by every renderer so the screen and the exports agree: each glyph becomes its
 * Unicode equivalent (`symbol-fonts.ts`), drawn in a family list that ends in the bundled symbol
 * face (`withSymbolFallbackFamily`). DOM-free.
 *
 * `probe` says whether `family` itself paints `char` (a canvas probe on screen). Without one, as in
 * an export opened on a device nobody can probe, the font counts as missing.
 */
export type SymbolGlyphProbe = (family: string, char: string) => boolean;

/**
 * A bullet marker in `family` as a device without the font shows it, or `undefined` to keep it
 * as it is. The result is `marker` itself when it is already Unicode (it keeps its font, with the
 * fallback after it); otherwise it is the Unicode equivalent (a plain bullet when one is unknown),
 * drawn in the paragraph's font.
 */
export function symbolMarkerFallback(
	family: string | undefined,
	marker: string,
	probe?: SymbolGlyphProbe,
): string | undefined {
	const glyphs = [...marker].filter((char) => char.trim());
	if (!isSymbolEncodedFont(family) || glyphs.every((char) => probe?.(family!, char))) return;
	return /[\u0000-\u00ff\p{Co}]/u.test(glyphs.join(''))
		? (symbolTextToUnicode(family, marker) ?? '\u2022')
		: marker;
}

/**
 * Run text in `family` as a device without the font shows it, or `undefined` when nothing
 * changes: each glyph the font does not paint becomes its Unicode equivalent when that is one
 * UTF-16 unit, so offsets into the run stay valid; a glyph with none is left as it is.
 */
export function symbolTextFallback(
	family: string | undefined,
	text: string,
	probe?: SymbolGlyphProbe,
): string | undefined {
	if (!isSymbolEncodedFont(family)) return;
	let changed = false;
	let out = '';
	for (const char of text) {
		let mapped =
			char.trim() && !probe?.(family!, char) ? symbolCharToUnicode(family, char) : undefined;
		if (mapped?.length === char.length) changed = true;
		else mapped = char;
		out += mapped;
	}
	return changed ? out : undefined;
}
