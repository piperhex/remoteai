/**
 * What the PDF writer needs from a font it writes as Type0 / CIDFontType2 with 2-byte CIDs and a
 * ToUnicode CMap: a subset of a real TrueType font (`pdf-embedded-font.ts`) or the glyphless
 * font of the invisible text layer (`pdf-text-layer-font.ts`). DOM-free.
 */

/** A font the PDF writes as Type0 / CIDFontType2 with 2-byte CIDs (`PdfVectorPage.embeddedText`). */
export interface PdfCidFont {
	readonly family: string;
	readonly bold: boolean;
	readonly italic: boolean;
	/** Advance width of `text` in em units. */
	width(text: string): number;
	/** Advance in the PDF width table's units when the exporter supplies a rounding rule. */
	readonly pdfWidth?: (text: string) => number;
	pdfGlyphWidth?(glyph: number): number;
	/** The pair adjustment between two characters in em units (negative pulls them together). */
	kern?(left: string, right: string): number;
	/** `text` as the hex digits of 2-byte CIDs (no angle brackets); marks the glyphs as used. */
	encode(text: string): string;
	/** One glyph as the hex digits of a CID, standing for `text` in the ToUnicode map. */
	encodeGlyph?(glyph: number, text: string, shaped?: boolean): string;
	/** Everything the PDF needs to write the font objects. */
	build(): PdfFontParts;
}

export interface PdfFontParts {
	fontFile: Uint8Array;
	/** Advance per CID in 1/1000 em, starting at CID 0. */
	widths: number[];
	toUnicode: string;
	descriptor: {
		flags: number;
		bbox: [number, number, number, number];
		italicAngle: number;
		ascent: number;
		descent: number;
		capHeight: number;
		stemV: number;
	};
}

const hex4 = (value: number) => value.toString(16).padStart(4, '0');
const utf16 = (code: number) => {
	if (code < 0x10000) return hex4(code);
	const v = code - 0x10000;
	return hex4(0xd800 + (v >> 10)) + hex4(0xdc00 + (v & 0x3ff));
};

/** A ToUnicode CMap sending CID `index + 1` to `codes[index]`. */
export function toUnicodeCMap(codes: readonly (number | string)[]): string {
	return unicodeCMap(
		codes.map((code, index) => [index + 1, code]),
		2,
	);
}

/** A ToUnicode CMap for a simple font with single-byte character codes. */
export function simpleFontUnicodeCMap(entries: readonly (readonly [number, number])[]): string {
	return unicodeCMap(entries, 1);
}

function unicodeCMap(
	entries: readonly (readonly [number, number | string])[],
	bytes: 1 | 2,
): string {
	const lines = [
		'/CIDInit /ProcSet findresource begin',
		'12 dict begin',
		'begincmap',
		'/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
		'/CMapName /Adobe-Identity-UCS def',
		'/CMapType 2 def',
		'1 begincodespacerange',
		bytes === 1 ? '<00> <FF>' : '<0000> <FFFF>',
		'endcodespacerange',
	];
	for (let start = 0; start < entries.length; start += 100) {
		const chunk = entries.slice(start, start + 100);
		lines.push(`${chunk.length} beginbfchar`);
		for (const [source, code] of chunk) {
			const mapped =
				typeof code === 'number'
					? utf16(code)
					: Array.from(code, (character) => utf16(character.codePointAt(0)!)).join('');
			lines.push(`<${source.toString(16).padStart(bytes * 2, '0')}> <${mapped}>`);
		}
		lines.push('endbfchar');
	}
	lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
	return lines.join('\n');
}
