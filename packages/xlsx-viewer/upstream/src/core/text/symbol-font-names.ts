/**
 * Which fonts are symbol-encoded, by name only: no glyph tables, so the document model and
 * layout can ask without loading `symbol-fonts.ts`. DOM-free.
 */

/** Fonts whose characters select glyphs by code rather than by Unicode meaning. */
export const OFFICE_SYMBOL_FONTS = [
	'Symbol',
	'Wingdings',
	'Wingdings 2',
	'Wingdings 3',
	'Webdings',
] as const;

/** The first family of a CSS-like list, unquoted and in lower case. */
export function normaliseFamily(family: string | undefined): string {
	return (family ?? '')
		.split(',')[0]!
		.trim()
		.replace(/^["']|["']$/g, '')
		.toLowerCase();
}

/** Whether `family` is one of Office's symbol-encoded fonts (Symbol, Wingdings 1-3, Webdings). */
export function isSymbolEncodedFont(family: string | undefined): boolean {
	return /^(symbol|wingdings( [23])?|webdings)$/.test(normaliseFamily(family));
}

/**
 * Whether `family` is a symbol-encoded font Word 16 has on Windows: Office's symbol fonts, Marlett,
 * Bookshelf Symbol 7, MT Extra, MS Outlook and MS Reference Specialty. Word reads a `w:sym` code
 * below U+0100 in these as the symbol's U+F0xx code, measured in its PDFs (#734); a font it lacks
 * and only named like one (ZapfDingbats, Monotype Sorts, Symbol Std) draws the code as text.
 */
export function isWordSymbolFont(family: string | undefined): boolean {
	return (
		isSymbolEncodedFont(family) ||
		/^(marlett|bookshelf symbol 7|mt extra|ms outlook|ms reference specialty)$/.test(
			normaliseFamily(family),
		)
	);
}

/**
 * Whether `family` is probably symbol-encoded: one of Office's symbol fonts, or a font named like
 * the other common ones (Marlett, MT Extra, Monotype Sorts, MS Outlook, Bookshelf Symbol...).
 * Without the font file this is the best guess of how a code below U+0100 is meant. Segoe UI
 * Symbol and Noto Sans Symbols are Unicode fonts.
 */
export function isLikelySymbolFont(family: string | undefined): boolean {
	return /dings|^symbol|bookshelf symbol|sorts|^(marlett|mt extra|ms outlook|ms reference specialty)$/.test(
		normaliseFamily(family),
	);
}

/**
 * The bundled face a renderer names after the Unicode equivalents of symbol-font text where the
 * font is missing (`symbol-fallback.ts`); `ooxml-ui` ships it as an inline `@font-face` rule.
 */
export const SYMBOL_FALLBACK_FAMILY = 'OOXML Noto Symbols';
