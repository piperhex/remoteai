/**
 * A TrueType font embedded in a PDF as a subset Type0 / CIDFontType2 font with a ToUnicode CMap,
 * so text outside WinAnsi (any script, a minus sign) stays real, selectable text. Characters get
 * sequential CIDs in the order they are first used; the subset is cut when the PDF is built.
 * DOM-free.
 */
import {
	embeddingPermission,
	mayEmbedFontSubset,
	parseTrueType,
	subsetTrueType,
	type TrueTypeFont,
	type TrueTypeSubset,
} from '../../text/index';
import type { PairKerning } from '../../text/truetype/kerning';
import { sfntFromWebFont } from '../../text/truetype/woff';
import { standardLatinLigatureClusters } from '../../text/truetype/glyph-substitution';
import { toUnicodeCMap, type PdfCidFont, type PdfFontParts } from './pdf-cid-font';
import { PdfTextLayerFont } from './pdf-text-layer-font';

export type { PdfCidFont, PdfFontParts } from './pdf-cid-font';

/**
 * The glyph a symbol font's file draws for a code, its own or the picture a Unicode equivalent
 * stands for (`symbolFontGlyph` of `text/symbol-fonts`, passed in so the glyph tables load only
 * where they are used).
 */
export type PdfSymbolGlyph = (
	font: Pick<TrueTypeFont, 'glyphFor' | 'symbolEncoded'>,
	family: string,
	code: number,
) => number;

/**
 * The pair kerning table of a font (`pairKerning` of `text/truetype/kerning`, passed in so the
 * table reader loads only with a writer that kerns).
 */
export type PdfPairKerning = (font: TrueTypeFont) => PairKerning | undefined;

/** A font file the host supplies for embedding. */
export interface PdfFontFile {
	/** CSS family name the document's text asks for (case-insensitive). */
	family: string;
	bold?: boolean;
	italic?: boolean;
	/** TrueType bytes (`.ttf`, or a `.ttc` whose first font is used). */
	data: Uint8Array;
}

export class PdfEmbeddedFont implements PdfCidFont {
	readonly #cids = new Map<number | string, number>();
	readonly #used: number[] = [];
	readonly #codes: (number | string)[] = [];
	readonly family: string;
	readonly bold: boolean;
	readonly italic: boolean;
	readonly pdfWidth?: (text: string) => number;
	private constructor(
		file: PdfFontFile,
		readonly font: TrueTypeFont,
		readonly symbolGlyph?: PdfSymbolGlyph,
		readonly pairKerning?: PdfPairKerning,
		readonly symbolUnicode?: (family: string, code: number) => number | undefined,
		private readonly truncateWidths = false,
		private readonly roundWidths?: (width: number) => number,
	) {
		this.family = file.family;
		// The host's flag, or the font's own weight (a bold face the host did not flag).
		this.bold = !!file.bold || (font.weightClass ?? 400) >= 600;
		// The host's flag, or the font's own slant (a non-zero italic angle in its `post` table).
		this.italic = !!file.italic || font.italicAngle !== 0;
		if (roundWidths) this.pdfWidth = (text) => roundWidths(this.width(text) * 1000);
	}
	/**
	 * `undefined` when the bytes are neither TrueType/OpenType nor WOFF 1.0 (WOFF2 is not unpacked),
	 * or the font's licence forbids embedding.
	 */
	static create(
		file: PdfFontFile,
		symbolGlyph?: PdfSymbolGlyph,
		pairKerning?: PdfPairKerning,
		symbolUnicode?: (family: string, code: number) => number | undefined,
		truncateWidths?: boolean,
		roundWidths?: (width: number) => number,
	): PdfEmbeddedFont | undefined {
		// A WOFF 1.0 web font (what a host often passes for the screen) is unpacked to its sfnt.
		const font = parseTrueType(sfntFromWebFont(file.data));
		// A PDF carries a subset of the outlines: restricted, no-subsetting and bitmap-only faces
		// may not be embedded that way.
		if (!font || !mayEmbedFontSubset(embeddingPermission(font.embeddingFlags))) return undefined;
		return new PdfEmbeddedFont(
			file,
			font,
			symbolGlyph,
			pairKerning,
			symbolUnicode,
			truncateWidths,
			roundWidths,
		);
	}
	#coversCache = new Map<string, boolean>();
	#widthCache = new Map<string, number>();
	/** Whether the font has a glyph for every character of `text` (controls excepted). */
	covers(text: string): boolean {
		const cached = this.#coversCache.get(text);
		if (cached !== undefined) return cached;
		let result = true;
		for (const char of text) {
			const code = char.codePointAt(0)!;
			if (code < 32 || code === 0xa0) continue;
			if (!this.glyphOf(code)) {
				// A symbol font writes a code it has no picture for as its missing-glyph box (glyph 0).
				if (this.font.symbolEncoded && (code <= 0xff || (code >= 0xf020 && code <= 0xf0ff)))
					continue;
				result = false;
				break;
			}
		}
		if (this.#coversCache.size < 4096) this.#coversCache.set(text, result);
		return result;
	}
	/** Advance width of `text` in em units. */
	width(text: string): number {
		const cached = this.#widthCache.get(text);
		if (cached !== undefined) return cached;
		let total = 0;
		for (const char of text) total += this.font.advance(this.#glyph(char)) / this.font.unitsPerEm;
		if (this.#widthCache.size < 4096) this.#widthCache.set(text, total);
		return total;
	}
	#pairs: PairKerning | undefined | null = null;
	glyphWidth(glyph: number): number {
		return this.font.advance(glyph) / this.font.unitsPerEm;
	}

	standardLigatures(text: string) {
		return standardLatinLigatureClusters(this.font, text);
	}
	/**
	 * The pair adjustment between two characters in em units (negative pulls them together); zero
	 * without the `pairKerning` reader.
	 */
	kern(left: string, right: string): number {
		return this.kernGlyphs(this.#glyph(left), this.#glyph(right));
	}
	kernGlyphs(first: number, second: number): number {
		if (this.#pairs === null) this.#pairs = this.pairKerning?.(this.font);
		if (!this.#pairs || !first || !second) return 0;
		return this.#pairs(first, second) / this.font.unitsPerEm;
	}
	pdfGlyphWidth(glyph: number): number {
		const width = this.roundWidths ?? (this.truncateWidths ? Math.floor : Math.round);
		return width(this.font.advance(glyph) * (1000 / this.font.unitsPerEm));
	}
	#glyph(char: string): number {
		const code = char.codePointAt(0)!;
		return this.glyphOf(code === 0xa0 || code < 32 ? 32 : code);
	}
	/** A symbol font also draws the Unicode equivalents of its pictures (a list's check mark). */
	glyphOf(code: number): number {
		return this.symbolGlyph
			? this.symbolGlyph(this.font, this.family, code)
			: this.font.glyphFor(code);
	}
	/** `text` as the hex digits of 2-byte CIDs (no angle brackets); marks the glyphs as used. */
	encode(text: string): string {
		let out = '';
		for (const char of text) out += this.encodeGlyph(this.#glyph(char), char);
		return out;
	}
	/** One glyph as the hex digits of a CID, standing for `text` in the ToUnicode map. */
	encodeGlyph(glyph: number, text: string, shaped = false): string {
		// Each character drawn with glyph 0 (the missing-glyph box) has a CID of its own, as in Word's
		// PDFs: the ToUnicode map gives the character, the subset a copy of glyph 0 there.
		const rawCode = text.codePointAt(0)!;
		// A symbol font's code: its private-use form, or the byte that selects the same picture.
		const symbolCode =
			(rawCode >= 0xf000 && rawCode <= 0xf0ff) ||
			(rawCode > 0x20 && rawCode <= 0xff && rawCode !== 0xa0);
		const code =
			text !== String.fromCodePoint(rawCode)
				? text
				: this.font.symbolEncoded && symbolCode
					? (this.symbolUnicode?.(this.family, rawCode) ?? rawCode)
					: rawCode;
		// A substituted glyph can also be the default glyph for a different character.
		const substituted = shaped && glyph !== this.#glyph(text);
		const key = typeof code === 'string' || substituted ? `${glyph}:${code}` : glyph || -code - 1;
		let cid = this.#cids.get(key);
		if (cid === undefined) {
			cid = this.#used.length + 1;
			this.#cids.set(key, cid);
			this.#used.push(glyph);
			this.#codes.push(code);
		}
		return cid.toString(16).padStart(4, '0');
	}
	get used(): boolean {
		return this.#used.length > 0;
	}
	/** The hex code of one space glyph, for word spacing. */
	get spaceCode(): string {
		return this.encode(' ');
	}
	/** Everything the PDF needs to write the font objects. */
	build(): PdfFontParts {
		const subset: TrueTypeSubset = subsetTrueType(this.font, this.#used);
		const scale = 1000 / this.font.unitsPerEm;
		const widths = subset.glyphs.map((glyph) => this.pdfGlyphWidth(glyph));
		const units = (value: number) => Math.round(value * scale);
		const [x0, y0, x1, y1] = this.font.bbox;
		const ascent = units(this.font.ascent);
		return {
			fontFile: subset.data,
			widths,
			toUnicode: toUnicodeCMap(this.#codes),
			descriptor: {
				flags: 4 | (this.italic ? 64 : 0) | (this.bold ? 262144 : 0),
				bbox: [units(x0), units(y0), units(x1), units(y1)],
				italicAngle: this.italic && !this.font.italicAngle ? -12 : this.font.italicAngle,
				ascent,
				descent: units(this.font.descent),
				capHeight: this.font.capHeight ? units(this.font.capHeight) : Math.round(ascent * 0.7),
				stemV: this.bold ? 140 : 80,
			},
		};
	}
}

/**
 * The embedded fonts for a document: matched by family and style, with every other font as a
 * fallback for characters the match lacks.
 */
export class PdfFontSet {
	readonly fonts: PdfEmbeddedFont[];
	#textLayer: PdfTextLayerFont | undefined;
	/**
	 * Write text in a family no supplied font is named for with a supplied font that covers it,
	 * rather than an unembedded standard PDF font (PDF/A needs every font embedded).
	 */
	readonly embedAll: boolean;
	/** The supplied family that stands in for a family no file is named for, if any. */
	readonly #substitute: ((family: string) => string | undefined) | undefined;
	constructor(
		files: readonly PdfFontFile[] = [],
		options: {
			embedAll?: boolean;
			substitute?: (family: string) => string | undefined;
			symbolGlyph?: PdfSymbolGlyph;
			/** Reads each font's pair kerning for `kern` (without it, fonts do not kern). */
			pairKerning?: PdfPairKerning;
			/**
			 * The code ToUnicode gives a symbol font's code, U+F0xx or a byte from 0x21 to 0xFF (#586,
			 * #734); without it the code is written as it is.
			 */
			symbolUnicode?: (family: string, code: number) => number | undefined;
			truncateWidths?: boolean;
			roundWidths?: (width: number) => number;
		} = {},
	) {
		this.embedAll = !!options.embedAll;
		this.#substitute = options.substitute;
		this.fonts = files.flatMap((file) => {
			const font = PdfEmbeddedFont.create(
				file,
				options.symbolGlyph,
				options.pairKerning,
				options.symbolUnicode,
				options.truncateWidths,
				options.roundWidths,
			);
			return font ? [font] : [];
		});
	}
	get size(): number {
		return this.fonts.length;
	}
	/**
	 * The glyphless font of this document's invisible text layer, for text over a picture of it
	 * that no supplied font can write (one font for every page, created on first use).
	 */
	get textLayer(): PdfTextLayerFont {
		this.#textLayer ??= new PdfTextLayerFont();
		return this.#textLayer;
	}
	/** The best font that has every character of `text`, or `undefined`. */
	pick(family: string, bold: boolean, italic: boolean, text: string): PdfEmbeddedFont | undefined {
		return this.rankCandidates(family, bold, italic).find((font) => font.covers(text));
	}

	protected rankCandidates(family: string, bold: boolean, italic: boolean): PdfEmbeddedFont[] {
		const names = this.familyNames(family);
		const rank = (font: PdfEmbeddedFont) => {
			const index = names.indexOf(font.family.toLowerCase());
			const familyOrder = index < 0 ? names.length : index;
			const stylePenalty = (font.bold === bold ? 0 : 2) + (font.italic === italic ? 0 : 1);
			return familyOrder * 4 + stylePenalty;
		};
		// A symbol font "covers" Latin text with its pictures: it writes only text asked of it.
		return this.fonts
			.filter((font) => !font.font.symbolEncoded || names.includes(font.family.toLowerCase()))
			.sort((a, b) => rank(a) - rank(b));
	}
	/** Whether text in `family` should be written with a supplied font when one covers it. */
	prefers(family: string): boolean {
		return this.embedAll ? this.fonts.length > 0 : this.has(family);
	}
	/** Whether a font was asked for by name (so a standard font would be a substitution). */
	has(family: string): boolean {
		const names = this.familyNames(family);
		return this.fonts.some((font) => names.includes(font.family.toLowerCase()));
	}
	/** Whether `font` is one `family` names, or the supplied family that stands in for it. */
	writes(family: string, font: PdfEmbeddedFont): boolean {
		return this.familyNames(family).includes(font.family.toLowerCase());
	}
	/** The lower-case names `family` lists, and the supplied family substituted for it. */
	protected familyNames(family: string): string[] {
		const names = family.split(',').map((name) =>
			name
				.trim()
				.replace(/^['"]|['"]$/g, '')
				.toLowerCase(),
		);
		const substitute = this.#substitute?.(family);
		return substitute ? [...names, substitute.toLowerCase()] : names;
	}
}
