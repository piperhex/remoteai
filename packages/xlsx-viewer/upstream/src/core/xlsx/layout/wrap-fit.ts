// Excel's tests for whether wrapped text fits on a line, on screen and on the printer (#752).
//
// Measured through Excel's COM object model (`Rows(n).AutoFit`, then `RowHeight`) and its native
// PDF export, with 14 families in their four faces from 6 to 36 pt, columns from 40 to 444 device
// pixels, indents of 1 to 8 levels and Normal fonts with digits of 8 to 14 px (at 144 dpi; see the
// parity checklist for what that leaves open at 96 dpi): every row follows these rules, but for
// a few with accented letters, which the table measures as their base letters.
//
// Excel measures the text with the font's whole-pixel advances at the pixel em
// (`Math.round(points * dpi / 72)`), which hinting can make a pixel or more wider or narrower than
// the design advance (`hinted-advances.ts`), and adds `floor(ascent / 5)` px to italic text. On
// screen a line of width `w` fits a column of `c` pixels when
//
//   w + 3 <= room   and   w * (4 * mdw + 1) <= 4 * mdw * room,   room = c - 2 * ceil(d / 4) - indent
//
// where `mdw` is the Normal font's maximum digit width (the column-width unit), `d` the cell
// font's own digit width and `indent` three of the Normal font's spaces per indent level, all in
// whole pixels: so Excel keeps a margin that grows by one pixel for every `4 * mdw` pixels of
// text. The printer (600 dpi) keeps a fixed margin instead: a line fits when
// `w <= c - 2 * ceil(d / 4) - 4 - indent` in printer pixels, with the advances, digit and spaces
// at the printer's pixel em.
import type { MeasureText } from './autofit';
import { fallbackSlant, hintedFace, loadHintedAdvances, type Device } from './hinted-advances';
import type { FontView } from './types';
import { DEFAULT_MAX_DIGIT_WIDTH } from './units';

const DIGITS = '0123456789';
const PRINT_DPI = 600;
const SCREEN_DPI = 96;
const PRINT_SCALE = PRINT_DPI / SCREEN_DPI;

/** The pixel em of `font` on `device`. */
const pixelEm = (font: FontView, device: Device): number =>
	Math.round(device === 'print' ? font.sizePx * PRINT_SCALE : font.sizePx);

/**
 * The width of `text` in `font` in device pixels at pixel em `em`: the measured whole-pixel
 * advances where the table has the character, `measure`'s (unhinted) width scaled to the em for
 * the rest.
 */
function deviceWidth(
	text: string,
	font: FontView,
	measure: MeasureText,
	em: number,
	device: Device,
): number {
	const face = hintedFace(font.family, font.bold, font.italic, em, device);
	let width = 0;
	let rest = '';
	for (let index = 0; index < text.length; index++) {
		const advance = face?.advance(text.charCodeAt(index));
		if (advance === undefined) rest += text[index];
		else width += advance;
	}
	if (rest && font.sizePx > 0) width += (measure(rest, font) * em) / font.sizePx;
	return width;
}

/** The pixels Excel adds to the width of italic text in `font` at pixel em `em`. */
function slant(font: FontView, em: number, device: Device): number {
	if (!font.italic) return 0;
	return hintedFace(font.family, font.bold, true, em, device)?.slant ?? fallbackSlant(em);
}

/**
 * The width Excel's screen (96 dpi) measures `text` with: the font's whole-pixel advances at its
 * pixel em, from the measured table where it has the face and character (once loaded, see
 * `hinted-advances.ts`), else `measure`'s (unhinted) width scaled to that em.
 */
export function screenTextWidth(text: string, font: FontView, measure: MeasureText): number {
	return deviceWidth(text, font, measure, pixelEm(font, 'screen'), 'screen');
}

/** Room Excel's cell padding takes from a column for text in a font whose digits are `digit` px. */
const paddingPixels = (digit: number): number => 2 * Math.ceil(digit / 4);

/** The widest digit of `font` at pixel em `em` on `device`, in whole device pixels. */
const deviceDigit = (font: FontView, measure: MeasureText, em: number, device: Device) =>
	Math.round(Math.max(...Array.from(DIGITS, (d) => deviceWidth(d, font, measure, em, device))));

/**
 * Excel's indent per level on `device`, in its pixels: three spaces of the workbook's Normal
 * font (`normal`), measured as Excel measures them.
 */
export function indentUnit(normal: FontView, measure: MeasureText, device: Device): number {
	return 3 * deviceWidth(' ', normal, measure, pixelEm(normal, device), device);
}

/**
 * Excel's screen wrap rule for one font: `room(column)` is the room for text in a column of
 * `column` pixels, and a line fits when `extent(line) <= room(column)`.
 */
export interface ScreenWrap {
	room(column: number): number;
	extent(text: string): number;
}

/**
 * Excel's screen wrap rule for `font` at 96 dpi, with `mdw` the Normal font's maximum digit width
 * (the unit of the column widths). Subtract the indent ({@link indentUnit}) from the column.
 */
export function screenWrap(
	font: FontView,
	measure: MeasureText,
	mdw = DEFAULT_MAX_DIGIT_WIDTH,
): ScreenWrap {
	void loadHintedAdvances();
	const em = pixelEm(font, 'screen');
	const padding = paddingPixels(deviceDigit(font, measure, em, 'screen'));
	const italic = slant(font, em, 'screen');
	const quarters = 4 * Math.max(1, mdw);
	return {
		room: (column) => column - padding,
		extent: (text) => {
			const w = deviceWidth(text, font, measure, em, 'screen') + italic;
			return Math.max(w + 3, (w * (quarters + 1)) / quarters);
		},
	};
}

/** The widest digit of `font` as `measure` measures it, in CSS pixels at the font's size. */
export const digitPixels = (font: FontView, measure: MeasureText): number =>
	Math.max(...Array.from(DIGITS, (digit) => measure(digit, font)));

/**
 * The width Excel's printed (600 dpi) wrap leaves for text in a printed column of `column` CSS
 * pixels, for text measured at the font's own size in CSS pixels (`font.sizePx`), with `digit`
 * the font's widest digit in the same unit: Excel's margin, with the room scaled by the ratio of
 * the font size to the printer's whole pixel em. For text whose advances are only known
 * unhinted (rich text); {@link printWrap} measures as Excel's printer does.
 */
export function printWrapWidth(column: number, font: FontView, digit: number): number {
	const size = font.sizePx * PRINT_SCALE;
	const em = Math.round(size);
	if (!(em > 0)) return column;
	const printerDigit = Math.round((digit * em) / font.sizePx);
	const room = column * PRINT_SCALE - paddingPixels(printerDigit) - 4;
	return (room / PRINT_SCALE) * (size / em);
}

/** A width and the measure that wraps text within it, both in CSS pixels. */
export interface PrintWrap {
	readonly width: number;
	readonly measure: (text: string) => number;
}

/**
 * Excel's printed (600 dpi) wrap of text in `font` in a printed column of `column` CSS pixels,
 * less `indent` printer pixels ({@link indentUnit} per level): a line fits when
 * `measure(line) <= width`, which is Excel's printer test on the font's whole-pixel advances at
 * the printer's pixel em, with `measure`'s widths scaled to that em where the table has no
 * advances.
 */
export function printWrap(
	column: number,
	font: FontView,
	measure: MeasureText,
	indent = 0,
): PrintWrap {
	const em = pixelEm(font, 'print');
	if (!(em > 0)) return { width: column, measure: (text) => measure(text, font) };
	const padding = paddingPixels(deviceDigit(font, measure, em, 'print'));
	const italic = slant(font, em, 'print');
	// The printed column is a whole number of printer pixels but not of CSS pixels: the tolerance
	// keeps a line exactly as wide as the room on it.
	const room = column * PRINT_SCALE - padding - 4 - indent + 1e-6;
	return {
		width: room / PRINT_SCALE,
		measure: (text) => (deviceWidth(text, font, measure, em, 'print') + italic) / PRINT_SCALE,
	};
}
