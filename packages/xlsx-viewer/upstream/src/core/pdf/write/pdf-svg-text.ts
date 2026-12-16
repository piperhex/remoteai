import { deviceGlyphAdjustments } from './pdf-static-text';
import type { PdfVectorPage } from './pdf-vector';
import type { PdfFontSet } from './pdf-embedded-font';
import { pdfTextWidth } from './pdf-fonts';
import { resolvePdfTextFont, type PdfTextFont } from './pdf-drawing-font';
import { paintPdfText } from './pdf-drawing';
import { childElements } from './pdf-svg-dom';
import { inherited, number, parseColor, PdfFallback, resolveCurrentColor } from './pdf-svg-style';

interface Run {
	text: string;
	font: PdfTextFont;
	size: number;
	color: { r: number; g: number; b: number; a: number };
	alpha: number;
	shift: number;
	underline: boolean;
	strike: boolean;
	letterSpacing: number;
	kerning?: number[];
	glyphPlacements?: number[];
	width: number;
	glyphScale: number;
	link: string | null;
}

const MAX_RUNS = 100_000;

/** Maps a `font-family` value to the family the PDF matches fonts by (default: as written). */
export type SvgFontFamilyMapper = (value: string) => string;

const asWritten: SvgFontFamilyMapper = (value) => value;

/** Baseline offset, in em, for a `dominant-baseline` other than the alphabetic default. */
function baselineShift(value: string | null): number {
	switch (value) {
		case 'middle':
		case 'central':
			return 0.35;
		case 'hanging':
		case 'text-before-edge':
		case 'text-top':
			return 0.8;
		case 'text-after-edge':
		case 'ideographic':
		case 'text-bottom':
			return -0.2;
		default:
			return 0;
	}
}

/**
 * Draw one SVG `<text>` as real PDF text, row by row (the renderer's `tspan` rows carry x, y
 * and anchor; their `tspan` children are the styled runs). The page space is y-down, so each
 * run uses a flipped text matrix. Positions inside a row use approximate standard-font widths.
 */
export function drawSvgText(
	page: PdfVectorPage,
	text: Element,
	alpha: number,
	fonts?: PdfFontSet,
	familyOf: SvgFontFamilyMapper = asWritten,
): void {
	const rows = childElements(text).filter((child) => child.localName === 'tspan');
	if (!rows.length) {
		if (text.textContent) drawRow(page, text, [text], alpha, fonts, familyOf);
		return;
	}
	if (rows.every((row) => !childElements(row).some((child) => child.localName === 'tspan'))) {
		drawFlatSpans(page, text, rows, alpha, fonts, familyOf);
		return;
	}
	let count = 0;
	for (const row of rows) {
		const spans = childElements(row).filter((child) => child.localName === 'tspan');
		count += spans.length || 1;
		if (count > MAX_RUNS) throw new PdfFallback('too much text');
		drawRow(page, row, spans.length ? spans : [row], alpha, fonts, familyOf);
	}
}

function drawFlatSpans(
	page: PdfVectorPage,
	text: Element,
	spans: Element[],
	alpha: number,
	fonts: PdfFontSet | undefined,
	familyOf: SvgFontFamilyMapper,
): void {
	if (spans.length > MAX_RUNS) throw new PdfFallback('too much text');
	let x = number(text.getAttribute('x'), 0);
	let y = number(text.getAttribute('y'), 0);
	let line: Element[] = [];
	const paint = () => drawRow(page, text, line, alpha, fonts, familyOf, { x, y });
	for (const span of spans) {
		if (span.hasAttribute('x') || span.hasAttribute('y')) {
			if (line.length) {
				paint();
				for (const run of line) y += number(run.getAttribute('dy'));
			}
			line = [];
			x = number(span.getAttribute('x'), x);
			y = number(span.getAttribute('y'), y);
		}
		line.push(span);
	}
	if (line.length) paint();
}

function linkInkBounds(run: Run): [ascent: number, descent: number, left: number] {
	if (run.font.kind === 'standard') return [0.75 * run.size, 0.2 * run.size, 0];
	const font = run.font.font.font;
	let top = 0;
	let bottom = 0;
	let left = 0;
	let first = true;
	for (const character of run.text) {
		const outline = font.outline(font.glyphFor(character.codePointAt(0)!));
		if (outline.byteLength < 10) continue;
		const header = new DataView(outline.buffer, outline.byteOffset, 10);
		if (first) left = header.getInt16(2);
		first = false;
		top = Math.max(top, header.getInt16(8));
		bottom = Math.min(bottom, header.getInt16(4));
	}
	const scale = run.size / font.unitsPerEm;
	return [(top || font.capHeight || font.ascent) * scale, -bottom * scale, left * scale];
}

function paintRotatedGlyphs(
	page: PdfVectorPage,
	run: Run,
	x: number,
	y: number,
	grid: number,
	deviceFontSize: number,
	rotation: number,
): boolean {
	if (run.font.kind !== 'embedded' || run.underline || run.strike || run.link) return false;
	const [a, b, c, d, e, f] = page.currentTransform();
	const scale = Math.hypot(a, b);
	const determinant = a * d - b * c;
	if (determinant >= 0 || Math.abs(scale - Math.hypot(c, d)) > 0.00001) return false;
	const quarterTurn = Math.PI / 2;
	const radians = (rotation / 90) * quarterTurn;
	const matchesShape =
		Math.abs(a / scale - Math.cos(radians)) < 0.00001 &&
		Math.abs(b / scale + Math.sin(radians)) < 0.00001;
	const orientation10 = (Math.atan2(Math.sin(radians), Math.cos(radians)) / quarterTurn) * 900;
	const normalAngle = orientation10 < 0 ? Math.round(orientation10 * 1e9) / 1e9 : orientation10;
	const orientation = (Math.trunc(normalAngle) / 900) * quarterTurn;
	const cos = matchesShape ? Math.cos(orientation) : a / scale;
	const sin = matchesShape ? -Math.sin(orientation) : b / scale;
	const unit = grid * scale;
	const snap = (value: number) => Math.round(value / unit) * unit;
	const left = snap(a * x + c * y + e);
	const top = snap(b * x + d * y + f);
	const face = run.font.font;
	const em = run.size * scale;
	let width = 0;
	page.save();
	page.concat([
		d / determinant,
		-b / determinant,
		-c / determinant,
		a / determinant,
		(c * f - d * e) / determinant,
		(b * e - a * f) / determinant,
	]);
	page.fillColor(run.color.r, run.color.g, run.color.b);
	if (run.alpha < 1) page.alpha(run.alpha);
	for (const [index, character] of [...run.text].entries()) {
		const distance = Math.floor(width * deviceFontSize) * unit;
		page.save();
		page.concat([cos, sin, sin, -cos, left + snap(distance * cos), top + snap(distance * sin)]);
		page.embeddedText(face, em, 0, 0, character);
		page.restore();
		width +=
			face.width(character) + (run.kerning?.[index] ?? 0) / 1000 + run.letterSpacing / run.size;
	}
	page.restore();
	return true;
}

function drawRow(
	page: PdfVectorPage,
	row: Element,
	spans: Element[],
	alpha: number,
	fonts: PdfFontSet | undefined,
	familyOf: SvgFontFamilyMapper,
	origin?: { x: number; y: number },
): void {
	let shift = 0;
	const pairPlacement = row.getAttribute('data-pdf-pair-placement') === 'true';
	let total = 0;
	let chars = 0;
	let spaces = 0;
	const runs: Run[] = [];
	for (const span of spans) {
		const raw = span.textContent ?? '';
		shift += number(span.getAttribute('dy'));
		if (!raw) continue;
		const color = parseColor(resolveCurrentColor(span, inherited(span, 'fill') ?? '#000000'));
		if (!color) continue;
		const size = number(inherited(span, 'font-size'), 12);
		const weight = inherited(span, 'font-weight') ?? '';
		const family = familyOf(inherited(span, 'font-family') ?? '');
		const bold = weight === 'bold' || number(weight) >= 600;
		const italic = (inherited(span, 'font-style') ?? '') === 'italic';
		const font = resolvePdfTextFont(raw, family, bold, italic, fonts);
		if (!font) throw new PdfFallback('text outside the WinAnsi character set');
		const letterSpacing = number(span.getAttribute('letter-spacing'));
		const decoration = inherited(span, 'text-decoration') ?? '';
		const encoded = font.kind === 'embedded' ? raw : font.encoded;
		const characters = [...encoded];
		const face = font.kind === 'embedded' ? font.font : undefined;
		const pairAdjustments =
			face && inherited(span, 'font-kerning') === 'normal'
				? characters.slice(1).map((right, i) => face.kern(characters[i]!, right) * 1000)
				: undefined;
		// Device advances carry the line layout. Legacy kerning still offsets the second glyph.
		const glyphPlacements =
			pairPlacement && face?.font.tables.has('kern') && !face.font.tables.has('GPOS')
				? pairAdjustments?.map((value) => value / 2)
				: undefined;
		const kerning = glyphPlacements ? undefined : pairAdjustments;
		const glyphWidth =
			(font.kind === 'embedded' ? font.font.width(raw) : pdfTextWidth(encoded, font.baseFont)) *
				size +
			((kerning?.reduce((sum, value) => sum + value, 0) ?? 0) * size) / 1000;
		const requestedWidth =
			span.getAttribute('lengthAdjust') === 'spacingAndGlyphs'
				? number(span.getAttribute('textLength'), 0)
				: 0;
		const requestedScale = requestedWidth / glyphWidth;
		const glyphScale = requestedScale >= 0.01 && requestedScale <= 100 ? requestedScale : 1;
		const width = glyphWidth * glyphScale + letterSpacing * characters.length;
		total += width;
		chars += characters.length;
		spaces += (encoded.match(/ /g) ?? []).length;
		runs.push({
			text: encoded,
			font,
			size,
			color,
			alpha: alpha * color.a * number(inherited(span, 'fill-opacity'), 1),
			shift,
			underline: decoration.includes('underline'),
			strike: decoration.includes('line-through'),
			letterSpacing,
			...(kerning && { kerning }),
			...(glyphPlacements && { glyphPlacements }),
			width,
			glyphScale,
			link: span.getAttribute('data-pdf-text-link'),
		});
	}
	if (!runs.length) return;
	const deviceFontSize = number(row.getAttribute('data-pdf-device-font-size'));
	const layoutFontSize = number(row.getAttribute('data-pdf-layout-font-size'), deviceFontSize);
	const deviceScale = number(row.getAttribute('data-pdf-width-scale'), 1);
	const rotationGrid = number(row.getAttribute('data-pdf-rotation-grid'));
	const rotation = number(row.getAttribute('data-pdf-rotation-angle'));
	const wordSpacing = number(row.getAttribute('word-spacing'));
	const length =
		spans.length === 1 &&
		spans[0] === row &&
		row.getAttribute('lengthAdjust') === 'spacingAndGlyphs'
			? 0
			: number(row.getAttribute('textLength'), 0);
	const single = runs.length === 1 ? runs[0] : undefined;
	const ratio = length / total;
	const proportional =
		ratio >= 0.01 &&
		ratio <= 100 &&
		single?.font.kind === 'embedded' &&
		!single.kerning &&
		!single.letterSpacing &&
		!wordSpacing &&
		row.getAttribute('data-pdf-proportional-advances') === 'true';
	const distribute = length > 0 && chars > 0 ? (length - total) / chars : 0;
	total += wordSpacing * spaces + distribute * chars;
	const anchor = inherited(row, 'text-anchor');
	let x = origin?.x ?? number(row.getAttribute('x'), 0);
	const y =
		(origin?.y ?? number(row.getAttribute('y'), 0)) +
		baselineShift(inherited(row, 'dominant-baseline')) * runs[0]!.size;
	const drawTransform =
		row.getAttribute('data-pdf-round-origin') === 'true' ? page.currentTransform() : undefined;
	const millipoint = (value: number, scale: number, offset: number) =>
		(Math.round((value * scale + offset) * 1000) / 1000 - offset) / scale;
	if (anchor === 'middle') x -= total / 2;
	else if (anchor === 'end') x -= total;
	for (const run of runs) {
		const baseline = y + run.shift;
		const advance =
			run.width +
			wordSpacing * (run.text.match(/ /g) ?? []).length +
			distribute * [...run.text].length;
		if (
			rotationGrid > 0 &&
			deviceFontSize > 0 &&
			paintRotatedGlyphs(page, run, x, baseline, rotationGrid, deviceFontSize, rotation)
		) {
			x += advance;
			continue;
		}
		const adjustments =
			deviceFontSize > 0 && run.font.kind === 'embedded'
				? deviceGlyphAdjustments(
						run.font.font,
						run.text,
						deviceFontSize,
						'truncateFontAdvances',
						undefined,
						run.kerning,
						layoutFontSize,
						run.glyphPlacements,
					)
				: undefined;
		page.save();
		const [paintX, paintY] =
			drawTransform &&
			drawTransform[0] &&
			drawTransform[3] &&
			drawTransform[1] === 0 &&
			drawTransform[2] === 0
				? [
						millipoint(x, drawTransform[0], drawTransform[4]),
						millipoint(baseline, drawTransform[3], drawTransform[5]),
					]
				: [x, baseline];
		paintPdfText(page, {
			...run,
			size: proportional ? run.size * ratio : run.size,
			x: paintX,
			baseline: paintY,
			width: advance,
			decorationThickness: run.size * 0.06,
			spacing: {
				word: wordSpacing / run.glyphScale,
				character: proportional
					? 0
					: (run.letterSpacing + (adjustments ? 0 : distribute)) / run.glyphScale,
				...(proportional && { drawSize: run.size }),
				...(run.glyphScale * deviceScale !== 1 && { scale: run.glyphScale * deviceScale * 100 }),
				...(run.kerning && { kerning: run.kerning }),
				...(adjustments && { adjustments }),
			},
		});
		page.restore();
		if (run.link && run.alpha > 0 && advance > 0) {
			const [ascent, descent, left] = linkInkBounds(run);
			page.recordTextLink({
				url: run.link,
				rect: [
					x + Math.min(left * run.glyphScale, advance / 2),
					baseline - ascent,
					x + advance,
					baseline + descent,
				],
			});
		}
		x += advance;
	}
}
