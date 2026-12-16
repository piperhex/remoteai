// How Excel's printer wraps cell text (#752): shared by the painter and the printed row heights,
// so a row always holds the lines painted in it.
import { staticPdfText, type PdfFontSet } from '../../pdf/write';
import type { MeasureText } from '../layout/autofit';
import { cellFont, fontView } from '../layout/style-view';
import type { FontView } from '../layout/types';
import { INDENT_PX_PER_LEVEL } from '../layout/units';
import {
	digitPixels,
	indentUnit,
	printWrap,
	printWrapWidth,
	type PrintWrap,
} from '../layout/wrap-fit';
import type { Workbook } from '../model';

/** Measures text in CSS pixels with the faces that paint it. */
export const pdfMeasure =
	(fonts: PdfFontSet): MeasureText =>
	(text, { family, sizePx: size, bold, italic }) =>
		staticPdfText(text, { family, size, bold, italic }, fonts).width;

/** Excel's printed indent per level, in printer pixels: three of the Normal font's spaces. */
export function printIndentUnit(workbook: Workbook, fonts: PdfFontSet): number {
	const normal = workbook.styles[0]?.font ?? {};
	return indentUnit(fontView(cellFont(normal, normal), workbook.theme), pdfMeasure(fonts), 'print');
}

/**
 * The printed wrap of a cell's text in `font` in a printed column of `column` CSS pixels, indented
 * by `indent` levels of `unit` printer pixels: Excel's printer test ({@link printWrap}) for plain
 * text, and for rich text, which the painter lays out run by run with the faces' own advances,
 * Excel's margin on those advances.
 */
export function printedWrap(
	column: number,
	font: FontView,
	measure: MeasureText,
	indent: number,
	unit: number,
	rich: boolean,
): PrintWrap {
	if (!rich) return printWrap(column, font, measure, indent * unit);
	const width = printWrapWidth(column, font, digitPixels(font, measure));
	return {
		width: Math.max(0, width - indent * INDENT_PX_PER_LEVEL),
		measure: (text) => measure(text, font),
	};
}
