import {
	parseColor,
	staticPdfText,
	wrapPdfText,
	type PdfFontSet,
	type PdfVectorPage,
	type StaticPdfTextStyle,
} from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import type { BordersView, CellView, DataBarView, EdgeView, FontView } from '../layout/types';
import { printWrap } from '../layout/wrap-fit';
import { fitGeneral, formatGeneral } from '../numfmt/general';
import { isEastAsianLetter } from '../../text/east-asian';
import { calcBorderWidth, CALC_CELL_PADDING, CALC_PRINT_UNIT } from './calc-print';
import { paintCalcDataBarGradient } from './paint-data-bar-gradient';
import { paintCellGradient, paintCellPattern } from './paint-cell-fill';
import { paintCalcSparkline } from './paint-sparkline';
import { paintRichCellText } from './paint-rich-text';
import { graphemesOf } from '../../text/graphemes';
import { paintTextDecoration } from './paint-text-decoration';
import { printLinePoints } from './print-line-height';
import type { calcPrintFills } from './calc-print-fills';

export function fillRect(page: PdfVectorPage, box: PixelBox, color: string): void {
	const ink = parseColor(color);
	if (!ink || ink.a === 0) return;
	page.fillColor(ink.r, ink.g, ink.b);
	page.rect(box.x, box.y, box.w, box.h);
	page.op('f');
}

function paintEdge(
	page: PdfVectorPage,
	edge: EdgeView,
	x: number,
	y: number,
	toX: number,
	toY: number,
	calcFrame = false,
	endExtensions?: { start: number | undefined; end: number | undefined },
): void {
	const color = parseColor(edge.color);
	if (!color) return;
	page.strokeColor(color.r, color.g, color.b);
	const double = edge.style === 'double';
	const width = calcFrame && !double ? calcBorderWidth(edge.widthPx) : edge.widthPx;
	const dash =
		edge.style === 'dotted'
			? [width, width]
			: edge.style === 'dashed'
				? [3 * width, 2 * width]
				: [];
	// Calc's double border has two 10-twip strokes with a 15-twip gap.
	const stroke = double ? (calcFrame ? 2 / 3 : width / 3) : width;
	const cap = calcFrame && (double || (edge.style === 'solid' && width >= 0.5)) ? 2 : 0;
	page.lineStyle(stroke, endExtensions ? 0 : cap, 0, dash);
	if (cap === 2 && endExtensions) {
		const start = endExtensions.start ?? stroke / 2;
		const end = endExtensions.end ?? stroke / 2;
		if (x === toX) {
			y -= start;
			toY += end;
		} else {
			x -= start;
			toX += end;
		}
	}
	const gap = calcFrame ? 5 / 6 : width / 3;
	const offsetX = x === toX && double ? gap : 0;
	const offsetY = y === toY && double ? gap : 0;
	for (const side of double ? [-1, 1] : [0]) {
		page.op(
			`${x + side * offsetX} ${y + side * offsetY} m ${toX + side * offsetX} ${toY + side * offsetY} l S`,
		);
	}
}

const GRID_LINE: EdgeView = { widthPx: 0.5, style: 'solid', color: '#d9d9d9' };
// Descent measured with Calc's reference device, in ems.
const CALC_REFERENCE_DESCENT = new Map([
	['arial', 0.204],
	['arial narrow', 0.204],
	['microsoft yahei', 0.258],
]);

/** The room Excel leaves above and below a number turned a quarter turn, in pixels. */
const QUARTER_TURN_PADDING = 2;

export interface PdfCellView extends CellView {
	numberOverflow?: string;
	clipHeaderText?: boolean;
	/** The printer pixels Excel's printer indents wrapped text by (three Normal spaces a level). */
	printIndent?: number;
}

function textPrefix(text: string, width: number, measure: (text: string) => number): string {
	if (width <= 0) return '';
	if (measure(text) <= width) return text;
	const characters = [...text];
	let start = 0;
	let end = characters.length;
	while (start < end) {
		const count = (start + end + 1) >>> 1;
		if (measure(characters.slice(0, count).join('')) <= width) start = count;
		else end = count - 1;
	}
	return characters.slice(0, start).join('');
}

export type CellEdgePainter = (
	edge: EdgeView | undefined,
	gridLines: boolean,
	x: number,
	y: number,
	toX: number,
	toY: number,
) => void;

export function paintCellEdge(
	page: PdfVectorPage,
	edge: EdgeView | undefined,
	gridLines: boolean,
	x: number,
	y: number,
	toX: number,
	toY: number,
	calcFrame = false,
	endExtensions?: { start: number | undefined; end: number | undefined },
): void {
	const line = edge ?? (gridLines ? GRID_LINE : undefined);
	if (line) paintEdge(page, line, x, y, toX, toY, calcFrame && !!edge, endExtensions);
}

export function paintCellBorders(
	page: PdfVectorPage,
	edges: BordersView,
	{ x, y, w, h }: PixelBox,
	gridLines: boolean,
	paint: CellEdgePainter = paintCellEdge.bind(undefined, page),
): void {
	paint(edges.top, gridLines, x, y, x + w, y);
	paint(edges.right, gridLines, x + w, y, x + w, y + h);
	paint(edges.bottom, gridLines, x, y + h, x + w, y + h);
	paint(edges.left, gridLines, x, y, x, y + h);
}

export function paintCellSurface(
	page: PdfVectorPage,
	view: CellView,
	box: PixelBox,
	warn: (message: string) => void,
	calcProfile = false,
	fills?: ReturnType<typeof calcPrintFills>,
): void {
	const { x, y, w, h } = box;
	const background =
		fills?.background ?? ((box: PixelBox, color: string) => fillRect(page, box, color));
	const fill = view.fill;
	if (fill) {
		if ('background' in fill) background(box, fill.background);
		else {
			const paint = () => {
				if ('pattern' in fill) paintCellPattern(page, box, fill);
				else if (fill.paint) paintCellGradient(page, box, fill.paint);
				else warn('Gradient cell fills were left out.');
			};
			if (fills) fills.decoration(paint);
			else paint();
		}
	}
	const edges = view.borders;
	const sparkline = calcProfile ? view.sparkline : undefined;
	if (!sparkline && !view.dataBar && !edges.diagonalUp && !edges.diagonalDown) return;
	const decorate = () => {
		if (sparkline) paintCalcSparkline(page, sparkline, box);
		if (view.dataBar && calcProfile) paintCalcDataBar(page, view.dataBar, box);
		else if (view.dataBar) {
			const { start = 0, fraction, color } = view.dataBar;
			fillRect(page, { x: x + w * start, y: y + 2, w: w * fraction, h: Math.max(0, h - 4) }, color);
		}
		if (edges.diagonalUp) paintEdge(page, edges.diagonalUp, x, y + h, x + w, y);
		if (edges.diagonalDown) paintEdge(page, edges.diagonalDown, x, y, x + w, y + h);
	};
	if (fills) fills.decoration(decorate);
	else decorate();
}

function paintCalcDataBar(page: PdfVectorPage, bar: DataBarView, { x, y, w, h }: PixelBox): void {
	if (bar.fraction <= 0) return;
	const inset = 7 * CALC_PRINT_UNIT;
	const innerWidth = Math.max(0, w - 2 * inset);
	const rect = {
		x: x + inset + innerWidth * (bar.start ?? 0),
		y: y + inset,
		w: innerWidth * bar.fraction,
		h: Math.max(0, h - 2 * inset + CALC_PRINT_UNIT),
	};
	if (bar.gradient) {
		paintCalcDataBarGradient(page, rect, bar.color, bar.direction === 'rightToLeft');
	} else fillRect(page, rect, bar.color);
	if (bar.axis) {
		const ink = parseColor(bar.axis.color);
		if (!ink) return;
		// Calc snaps the dashed zero axis to the print device's drawing grid.
		const position = x + inset + innerWidth * bar.axis.fraction;
		const axis = Math.round(position / CALC_PRINT_UNIT) * CALC_PRINT_UNIT;
		const dash = 3 * CALC_PRINT_UNIT;
		page.strokeColor(ink.r, ink.g, ink.b);
		page.lineStyle(CALC_PRINT_UNIT, 0, 1, [dash, dash, dash, dash, dash, dash, dash]);
		page.op(`${axis} ${y} m ${axis} ${y + h} l S`);
	}
}

export function calcUsesEditText(view: CellView, box: PixelBox, fonts: PdfFontSet): boolean {
	if (view.rich || view.rotation || view.verticalText || /[\r\n]/u.test(view.text)) return true;
	if (!view.wrap || view.isNumber) return false;
	const font = view.font;
	return (
		staticPdfText(view.text, { ...font, size: font.sizePx }, fonts).width >
		box.w - 2 * CALC_CELL_PADDING - view.indentPx
	);
}

function calcSingleLineRuns(view: CellView): CellView['rich'] {
	const runs = view.rich;
	if (!runs || view.wrap || view.rotation || view.verticalText || view.shrink) return undefined;
	const firstBreak = runs.findIndex(({ text }) => /[\r\n]/u.test(text));
	if (firstBreak === -1) return runs;
	// The single-line edit engine removes paragraph breaks before applying run fonts.
	// Selections after the first removed break keep the font already applied to their text.
	return [
		...runs.slice(0, firstBreak),
		{
			font: runs[firstBreak]!.font,
			text: runs
				.slice(firstBreak)
				.map(({ text }) => text.replace(/[\r\n]+/gu, ''))
				.join(''),
		},
	];
}

export function paintCellText(
	page: PdfVectorPage,
	view: PdfCellView,
	box: PixelBox,
	fonts: PdfFontSet,
	warn: (message: string) => void,
	spillBounds?: (textWidth: number) => { left: number; right: number; rightIsCellEdge?: boolean },
	calcProfile = false,
	clip = box,
	deviceScale = 1,
): void {
	if (!view.text) return;
	if (
		(!calcProfile || view.rotation || view.verticalText) &&
		view.rich?.length &&
		view.rich.map(({ text }) => text).join('') === view.text
	)
		return paintRichCellText(page, view, box, fonts, warn, spillBounds, clip);
	const runs = calcProfile ? calcSingleLineRuns(view) : undefined;
	const uniformRun = runs?.length === 1 ? runs[0] : undefined;
	const font: FontView = uniformRun?.font ?? view.font;
	const { x, y, w, h } = box;
	const padding = calcProfile ? CALC_CELL_PADDING : 3;
	const available = Math.max(0, w - 2 * padding - view.indentPx);
	const deviceUnit = CALC_PRINT_UNIT / deviceScale;
	const deviceSize = (size: number) => Math.round(size / deviceUnit) * deviceUnit;
	// At scaled print sizes Calc gets ascent and descent from the 720 DPI PDF device.
	const printerPixel = 96 / 720 / deviceScale;
	const printerMetric = (size: number, ratio: number) => {
		const pixels = Math.round(size / printerPixel);
		const height = Math.round(pixels * ratio) * printerPixel;
		return Math.round(height / CALC_PRINT_UNIT) * CALC_PRINT_UNIT;
	};
	// Calc writes font sizes and text positions in PDF points to three decimal places.
	const millipoints = (72 / 96) * deviceScale * 1000;
	const printCoordinate = (value: number) =>
		calcProfile ? Math.round(value * millipoints) / millipoints : value;
	const printSize = (size: number) => {
		if (!calcProfile) return size;
		// Calc quantizes the unscaled font in hundredths of a millimeter, then rounds
		// the zoomed size to tenths of a point before converting back to sheet units.
		const base = Math.round(size / CALC_PRINT_UNIT) * CALC_PRINT_UNIT;
		const tenthsOfPoint = Math.round(base * deviceScale * 7.5);
		const logicalSize = tenthsOfPoint / (deviceScale * 7.5 * CALC_PRINT_UNIT);
		return printCoordinate(Math.round(logicalSize + 1e-9) * CALC_PRINT_UNIT);
	};
	const style = {
		family: font.family,
		size: printSize(font.sizePx),
		bold: font.bold,
		italic: font.italic,
		latinLigatures: calcProfile,
		...(calcProfile && { glyphPositionUnit: deviceUnit }),
	};
	const rich = !uniformRun
		? runs?.map(({ text, font }) => ({
				font,
				layout: staticPdfText(
					text,
					{ ...font, size: printSize(font.sizePx), latinLigatures: calcProfile },
					fonts,
				),
			}))
		: undefined;
	const richWidth = rich?.reduce((width, { layout }) => width + layout.width, 0);
	const measure = (text: string) =>
		text === view.text && richWidth !== undefined
			? richWidth
			: staticPdfText(text, style, fonts).width;
	if (view.shrink && !view.wrap) {
		const fullWidth = measure(view.text);
		if (fullWidth > available) style.size = Math.max(1, (style.size * available) / fullWidth);
	}
	let source =
		uniformRun?.text ?? (view.verticalText ? graphemesOf(view.text).join('\n') : view.text);
	// Excel fits a number to its cell even when the cell wraps, and fits a number turned a
	// quarter turn to the row height. Calc fits neither. Shrink to fit already made it fit.
	const quarterTurn = !calcProfile && Math.abs(view.rotation) === 90;
	const fitsNumber = calcProfile
		? !view.wrap && !view.rotation
		: !view.shrink && (!view.rotation || quarterTurn);
	const room = quarterTurn ? Math.max(0, h - 2 * QUARTER_TURN_PADDING) : available;
	const hashes = () =>
		view.numberOverflow ?? '#'.repeat(Math.max(1, Math.floor(room / Math.max(1, measure('#')))));
	const excelGeneral = !calcProfile && fitsNumber && view.generalValue !== undefined;
	if (excelGeneral) {
		// Excel counts a General number in digit widths against the cell less one margin.
		const chars = Math.floor((quarterTurn ? room : available + padding) / measure('0'));
		if ([...source].length > chars) {
			const fitted = fitGeneral(view.generalValue!, chars);
			source = fitted ? fitted.replace('.', view.generalDecimal ?? '.') : hashes();
		}
	} else if (
		calcProfile &&
		view.generalValue !== undefined &&
		fitsNumber &&
		measure(source) > available
	) {
		for (let width = 11; width >= 1; width--) {
			const formatted = formatGeneral(view.generalValue, width);
			if (measure(formatted) <= available) {
				source = formatted;
				break;
			}
		}
	}
	// Excel shows `#` across the cell for a number, a date or an error that does not fit.
	if (
		!excelGeneral &&
		fitsNumber &&
		(view.isNumber || (!calcProfile && view.isError)) &&
		measure(source) > room
	)
		source = hashes();
	if (calcProfile && view.isError && !view.wrap && !view.rotation && measure(source) > available)
		source = '###';
	if (view.numberFill && !view.wrap && !view.rotation) {
		const { character, index } = view.numberFill;
		const width = measure(character);
		const room = available - measure(source);
		if (width > 0 && room > width) {
			const fill = character.repeat(Math.min(4096, Math.floor(room / width)));
			source = source.slice(0, index) + fill + source.slice(index);
		}
	}
	// Excel's printer wraps text with its own margin and whole-pixel advances (print-wrap.ts).
	const wrap =
		view.wrap && !calcProfile
			? printWrap(w, font, (text) => measure(text), view.printIndent)
			: undefined;
	const lines = view.wrap
		? wrapPdfText(source, wrap?.width ?? available, wrap?.measure ?? measure)
		: source.split(/\r\n|\r|\n/);
	const calcMultiline = calcProfile && !view.verticalText && lines.length > 1;
	// Calc wraps using a whole-pixel printer font and truncates the line's cumulative advances
	// in worksheet units. Explicit paragraph breaks use the PDF coordinate grid directly.
	const wrapFontPixels = Math.round(style.size / printerPixel);
	const wrapFontSize = (wrapFontPixels * printerPixel) / CALC_PRINT_UNIT;
	const paintStyle: StaticPdfTextStyle =
		calcMultiline && view.wrap
			? {
					...style,
					roundGlyphPositions: /[\r\n]/u.test(source)
						? 'truncateFontAdvances'
						: { deviceFontSize: wrapFontSize },
				}
			: style;
	const printFont =
		calcProfile && fonts.has(font.family)
			? fonts.pick(font.family, font.bold, font.italic, '')
			: undefined;
	const scaledPrintFont = printFont !== undefined && deviceScale !== 1;
	const penGrid = scaledPrintFont ? CALC_PRINT_UNIT : deviceUnit;
	const face = calcMultiline || view.vAlign === 'center' ? printFont?.font : undefined;
	const editMetric = (height: number) => Math.round(height / CALC_PRINT_UNIT) * CALC_PRINT_UNIT;
	const scaledCenter = face && scaledPrintFont && view.vAlign === 'center';
	const centerAscent = scaledCenter
		? printerMetric(style.size, face.ascent / face.unitsPerEm)
		: undefined;
	// Excel spaces the lines of a cell by its printed row line height (#710).
	const printPoints =
		!calcProfile && lines.length > 1
			? printLinePoints(font.family, style.size * 0.75, font.bold, font.italic)
			: undefined;
	const printPitch = printPoints === undefined ? undefined : (printPoints * 96) / 72;
	const lineHeight =
		printPitch !== undefined
			? printPitch
			: centerAscent !== undefined && face
				? centerAscent + printerMetric(style.size, -face.descent / face.unitsPerEm)
				: face && calcMultiline
					? editMetric((style.size * face.ascent) / face.unitsPerEm) +
						editMetric((-style.size * face.descent) / face.unitsPerEm)
					: style.size *
						(face ? (face.ascent - face.descent) / face.unitsPerEm : calcMultiline ? 1 : 1.2);
	// The last line keeps the single-line text height, so its baseline matches a one-line cell.
	const textHeight =
		printPitch !== undefined
			? (lines.length - 1) * printPitch + style.size * 1.2
			: lines.length * lineHeight;
	const top =
		view.vAlign === 'center'
			? (h - textHeight) / 2
			: view.vAlign === 'bottom'
				? h - textHeight - 1
				: 1;
	const naturalBaseline = view.vAlign === 'center' || calcMultiline;
	const ascent = face && naturalBaseline ? face.ascent / face.unitsPerEm : 0.92;
	let firstBaseline =
		y +
		(calcProfile && view.vAlign === 'center' ? top : Math.max(1, top)) +
		(centerAscent === undefined ? style.size * ascent : centerAscent + CALC_PRINT_UNIT);
	if (
		printFont &&
		view.vAlign === 'bottom' &&
		!view.rotation &&
		(lines.length === 1 ? h >= style.size * 1.18 : calcMultiline)
	) {
		const eastAsian = [...source].find(isEastAsianLetter);
		const baselineFont =
			(eastAsian && fonts.pick(font.family, font.bold, font.italic, eastAsian)) || printFont;
		const descentFor = (face: typeof baselineFont, size: number) => {
			const descentEm =
				CALC_REFERENCE_DESCENT.get(face.family.toLowerCase()) ??
				-face.font.descent / face.font.unitsPerEm;
			return deviceScale === 1 ? deviceSize(descentEm * size) : printerMetric(size, descentEm);
		};
		let descent = descentFor(baselineFont, style.size);
		for (const { font } of rich ?? []) {
			const face = fonts.has(font.family) && fonts.pick(font.family, font.bold, font.italic, '');
			if (face) descent = Math.max(descent, descentFor(face, printSize(font.sizePx)));
		}
		// The inclusive print row contributes one unit to the zoomed 20-twip inset.
		const bottomPad = deviceScale === 1 ? CALC_CELL_PADDING : 34 * CALC_PRINT_UNIT;
		firstBaseline = y + h - bottomPad - descent - (lines.length - 1) * lineHeight;
	}
	const ink = parseColor(font.color);
	const spill = spillBounds?.(
		lines.reduce((widest, line) => Math.max(widest, measure(line)), 0) +
			2 * padding +
			view.indentPx,
	);
	// Calc ends the inclusive spill rectangle one device unit before the next cell.
	const clipInset = calcProfile && spill?.rightIsCellEdge ? deviceUnit : 0;
	page.save();
	page.rect(
		spill?.left ?? clip.x,
		clip.y,
		spill ? Math.max(0, spill.right - spill.left - clipInset) : clip.w,
		clip.h,
	);
	page.op('W n');
	if (view.rotation) {
		const radians = (-view.rotation * Math.PI) / 180;
		const centerX = x + w / 2;
		const centerY = y + h / 2;
		page.concat([1, 0, 0, 1, centerX, centerY]);
		page.concat([
			Math.cos(radians),
			Math.sin(radians),
			-Math.sin(radians),
			Math.cos(radians),
			0,
			0,
		]);
		page.concat([1, 0, 0, 1, -centerX, -centerY]);
	}
	page.fillColor(ink?.r ?? 0, ink?.g ?? 0, ink?.b ?? 0);
	for (let line = 0; line < lines.length; line++) {
		const sourceLine = lines[line]!;
		let content = sourceLine;
		if (view.hAlign === 'left' && !rich) {
			if (view.clipHeaderText) content = textPrefix(sourceLine, available, measure);
			else if (
				calcProfile &&
				!calcMultiline &&
				!view.isNumber &&
				!view.isError &&
				!view.wrap &&
				!view.rotation
			) {
				const visible = (spill?.right ?? clip.x + clip.w) - x - 2 * padding - view.indentPx;
				const width = measure(sourceLine);
				if (visible > 0 && visible < width) {
					// Calc stops shaping past the clip, keeping one character at the boundary.
					const characters = [...sourceLine];
					content = characters
						.slice(0, Math.floor((visible / width) * characters.length) + 1)
						.join('');
				}
			}
		}
		const text = rich ? undefined : staticPdfText(content, paintStyle, fonts);
		const width = text?.width ?? richWidth ?? 0;
		// Calc measures alignment at the unrounded font size before painting on the device grid.
		const alignmentWidth =
			calcProfile && !view.shrink && !rich ? (width * font.sizePx) / style.size : width;
		const centered = view.hAlign === 'center' || view.hAlign === 'centerContinuous';
		const left = centered
			? (w - (scaledPrintFont ? alignmentWidth + CALC_PRINT_UNIT : width)) / 2
			: view.hAlign === 'right'
				? w -
					padding -
					view.indentPx -
					(scaledPrintFont ? width : alignmentWidth) +
					(calcProfile ? penGrid : 0)
				: padding + view.indentPx;
		if (
			!view.rotation &&
			clip !== box &&
			(x + left + width <= clip.x || x + left >= clip.x + clip.w)
		)
			continue;
		const baseline = firstBaseline + line * lineHeight;
		// A line the clip hides entirely, as a merge's text past the page it continues on, is left out.
		if (
			!calcProfile &&
			!view.rotation &&
			clip !== box &&
			(baseline + style.size / 4 <= clip.y || baseline - style.size >= clip.y + clip.h)
		)
			continue;
		if (!view.rotation && baseline > y + h + style.size) break;
		let pen = x + left;
		if (centered && scaledPrintFont) pen = Math.floor(pen / penGrid) * penGrid;
		else if (calcProfile && (view.hAlign === 'right' || centered))
			pen = Math.round(pen / penGrid) * penGrid;
		for (const run of rich ??
			(text ? [{ font: { ...font, sizePx: style.size }, layout: text }] : [])) {
			const { layout, font } = run;
			if (layout.missingGlyphs) warn('Some cell characters have no available font.');
			if (rich) {
				const color = parseColor(font.color);
				page.fillColor(color?.r ?? 0, color?.g ?? 0, color?.b ?? 0);
			}
			layout.paint(page, printCoordinate(pen), printCoordinate(baseline));
			if (font.underline || font.strike)
				paintTextDecoration(
					page,
					font,
					fonts,
					pen,
					baseline,
					layout.width,
					calcProfile ? { size: printSize(font.sizePx), scale: deviceScale } : undefined,
				);
			pen += layout.width;
		}
	}
	page.restore();
	if (view.rich && !rich) warn('Rich cell text uses the cell font.');
}
