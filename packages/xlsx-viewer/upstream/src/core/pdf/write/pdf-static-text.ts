import {
	PdfFontSet,
	type PdfEmbeddedFont,
	type PdfFontFile,
	type PdfPairKerning,
} from './pdf-embedded-font';
import { encodeWinAnsi, pdfBaseFont, pdfTextWidth } from './pdf-fonts';
import type { PdfVectorPage } from './pdf-vector';

export interface StaticPdfFontOptions {
	fonts?: readonly PdfFontFile[];
	fontSubstitutions?: Readonly<Record<string, string>>;
	pdfA?: boolean;
	/** Truncate embedded advances to whole thousandths of an em for the Calc print device. */
	truncateWidths?: boolean;
}

export function staticPdfFonts(
	options: StaticPdfFontOptions,
	pairKerning?: PdfPairKerning,
): PdfFontSet {
	const substitutions = new Map(
		Object.entries(options.fontSubstitutions ?? {}).map(([family, face]) => [
			family.toLowerCase(),
			face,
		]),
	);
	return new PdfFontSet(options.fonts, {
		embedAll: options.pdfA === true,
		truncateWidths: options.truncateWidths === true,
		...(pairKerning && { pairKerning }),
		substitute: (family) => substitutions.get(family.trim().toLowerCase()),
	});
}

export interface StaticPdfTextStyle {
	family: string;
	size: number;
	bold?: boolean;
	italic?: boolean;
	/** Use the supplied font's standard Latin ligatures, retaining the original extraction text. */
	latinLigatures?: boolean;
	/** The device coordinate unit used to position glyphs in mixed-script runs. */
	glyphPositionUnit?: number;
	/**
	 * Apply device positioning to single-font runs. A supplied font height is in layout units
	 * and truncates cumulative advances while retaining the fractional height.
	 */
	roundGlyphPositions?:
		| boolean
		| 'truncateCumulative'
		| 'truncateFontAdvances'
		| { deviceFontSize: number };
}

interface StaticTextRun {
	text: string;
	face: PdfEmbeddedFont | undefined;
}

function encodedRun(
	text: string,
	face: PdfEmbeddedFont | undefined,
	base: string,
	size: number,
	ansi?: string,
	ligatures = false,
	glyphPositionUnit?: number,
	rounding?: StaticPdfTextStyle['roundGlyphPositions'],
) {
	const encoded = face
		? text
		: (ansi ?? [...text].map((character) => encodeWinAnsi(character) ?? '?').join(''));
	const shaped = ligatures && face ? face.standardLigatures(encoded) : undefined;
	const adjustments =
		face && glyphPositionUnit
			? deviceGlyphAdjustments(
					face,
					encoded,
					typeof rounding === 'object'
						? rounding.deviceFontSize
						: Math.round(size / glyphPositionUnit),
					rounding,
					shaped,
				)
			: undefined;
	const width = face
		? shaped
			? shaped.reduce((total, { glyph }) => total + face.font.advance(glyph), 0) /
				face.font.unitsPerEm
			: face.width(encoded)
		: pdfTextWidth(encoded, base);
	return {
		width: width * size,
		missingGlyphs: !face && ansi === undefined,
		paint(page: PdfVectorPage, x: number, y: number) {
			if (face)
				page.embeddedText(face, size, x, y, encoded, {
					...(shaped && { glyphs: shaped }),
					...(adjustments && { adjustments }),
				});
			else page.text(base, size, x, y, encoded);
		},
	};
}

/** Position glyphs on a text layout grid. */
export function deviceGlyphAdjustments(
	face: PdfEmbeddedFont,
	text: string,
	fontSize: number,
	rounding: StaticPdfTextStyle['roundGlyphPositions'],
	clusters?: ReturnType<PdfEmbeddedFont['standardLigatures']>,
	kerning?: readonly number[],
	layoutFontSize = fontSize,
	glyphPlacements?: readonly number[],
): number[] | undefined {
	if (!fontSize) return undefined;
	const glyphs =
		clusters?.map(({ glyph }) => glyph) ??
		Array.from(text, (character) => face.glyphOf(character.codePointAt(0)!));
	let cumulative = 0;
	let position = 0;
	const adjustments = glyphs.slice(0, -1).map((glyph, index) => {
		const width = (face.font.advance(glyph) * 1000) / face.font.unitsPerEm;
		let deviceWidth = Math.round((width * fontSize) / 1000);
		if (typeof rounding === 'object' || typeof rounding === 'string') {
			cumulative +=
				((rounding === 'truncateCumulative' ? Math.floor(width) : width) +
					(kerning?.[index] ?? 0)) *
				layoutFontSize;
			const next = Math.floor(
				(cumulative + (glyphPlacements?.[index] ?? 0) * layoutFontSize) / 1000,
			);
			deviceWidth = next - position;
			position = next;
		}
		return Math.trunc(Math.floor(width) - (deviceWidth * 1000) / fontSize + 0.5);
	});
	return adjustments.some(Boolean) ? adjustments : undefined;
}

/**
 * Keep the requested face for the characters it covers. Use the host's fallback only for
 * characters that need it, so a CJK caption can share a line with the sheet's Latin text.
 */
function fallbackRuns(
	text: string,
	style: StaticPdfTextStyle,
	fonts: PdfFontSet,
	primary: PdfEmbeddedFont | undefined,
): StaticTextRun[] | undefined {
	const { family, bold = false, italic = false } = style;
	const runs: StaticTextRun[] = [];
	const selected = new Map<string, PdfEmbeddedFont | undefined>();
	let hasFallback = false;
	for (const character of text) {
		const fromPrimary = primary?.covers(character) ? primary : undefined;
		let face = fromPrimary;
		if (!face && (primary || encodeWinAnsi(character) === undefined)) {
			if (!selected.has(character))
				selected.set(character, fonts.pick(family, bold, italic, character));
			face = selected.get(character);
			if (face) hasFallback = true;
		}
		const previous = runs.at(-1);
		if (previous?.face === face && previous) previous.text += character;
		else runs.push({ text: character, face });
	}
	return hasFallback ? runs : undefined;
}

function cssTextStyle(font: string, resolveFamily?: (family: string) => string) {
	const match = /^(normal|italic) (normal|bold) ([0-9.]+)px (.+)$/u.exec(font);
	if (!match?.[4]) return undefined;
	return {
		family: resolveFamily?.(match[4]) ?? match[4],
		size: Number(match[3]),
		bold: match[2] === 'bold',
		italic: match[1] === 'italic',
	};
}

/** Measure SVG chart text using the PDF fonts that will paint it. */
export function pdfCssTextWidth(
	fonts: PdfFontSet,
	resolveFamily?: (family: string) => string,
): (text: string, font: string) => number {
	return (text, font) => {
		const style = cssTextStyle(font, resolveFamily);
		return style ? staticPdfText(text, style, fonts).width : NaN;
	};
}

export function pdfCssFontMetrics(fonts: PdfFontSet, resolveFamily?: (family: string) => string) {
	return (font: string) => {
		const style = cssTextStyle(font, resolveFamily);
		if (!style || !fonts.has(style.family)) return undefined;
		const face = fonts.pick(style.family, style.bold, style.italic, '')?.font;
		if (!face) return undefined;
		const scale = style.size / face.unitsPerEm;
		return { ascent: face.ascent * scale, descent: -face.descent * scale };
	};
}

/** Measures and paints using the same embedded or standard font. */
export function staticPdfText(text: string, style: StaticPdfTextStyle, fonts: PdfFontSet) {
	const { family, size, bold = false, italic = false } = style;
	const winAnsi = encodeWinAnsi(text);
	const prefers = fonts.prefers(family);
	const primary =
		prefers && winAnsi === undefined ? fonts.pick(family, bold, italic, '') : undefined;
	const covered = primary?.covers(text);
	const runs =
		winAnsi === undefined && fonts.size && !covered
			? fallbackRuns(text, style, fonts, primary)
			: undefined;
	const base = pdfBaseFont(family, bold, italic);
	if (!runs) {
		const face = covered
			? primary
			: prefers || winAnsi === undefined
				? fonts.pick(family, bold, italic, text)
				: undefined;
		return encodedRun(
			text,
			face,
			base,
			size,
			winAnsi,
			style.latinLigatures,
			style.roundGlyphPositions ? style.glyphPositionUnit : undefined,
			style.roundGlyphPositions,
		);
	}
	const measured = runs.map(({ text, face }) =>
		encodedRun(
			text,
			face,
			base,
			size,
			face ? undefined : encodeWinAnsi(text),
			style.latinLigatures,
			style.glyphPositionUnit,
			style.roundGlyphPositions,
		),
	);
	return {
		width: measured.reduce((sum, run) => sum + run.width, 0),
		missingGlyphs: measured.some((run) => run.missingGlyphs),
		paint(page: PdfVectorPage, x: number, y: number) {
			for (const run of measured) {
				run.paint(page, x, y);
				x += run.width;
			}
		},
	};
}

/** Wrap at whitespace, splitting an oversized word at Unicode character boundaries. */
export function wrapPdfText(
	text: string,
	width: number,
	measure: (text: string) => number,
): string[] {
	const out: string[] = [];
	for (const paragraph of text.split(/\r\n|\r|\n/)) {
		let line = '';
		for (const word of paragraph.match(/\S+\s*|\s+/gu) ?? []) {
			if (line && measure((line + word).trimEnd()) > width) {
				out.push(line.trimEnd());
				line = '';
			}
			if (measure(word.trimEnd()) <= width) {
				line += word;
				continue;
			}
			for (const character of word) {
				if (line && measure(line + character) > width) {
					out.push(line.trimEnd());
					line = '';
				}
				line += character;
			}
		}
		out.push(line.trimEnd());
	}
	return out;
}
