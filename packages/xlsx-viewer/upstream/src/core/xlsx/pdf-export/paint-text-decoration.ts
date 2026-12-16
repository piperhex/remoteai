import { parseColor, type PdfFontSet, type PdfVectorPage } from '../../pdf/write';
import { PIXELS_PER_INCH } from '../../units/constants';
import type { FontView } from '../layout/types';
import { CALC_PRINT_UNIT } from './calc-print';

/** Calc measures decorations on the PDF reference device before placing the strokes. */
function paintCalcTextDecoration(
	page: PdfVectorPage,
	font: FontView,
	fonts: PdfFontSet,
	size: number,
	x: number,
	baseline: number,
	width: number,
	zoom: number,
): boolean {
	const face = fonts.has(font.family) && fonts.pick(font.family, font.bold, font.italic, '')?.font;
	if (!face) return false;
	const { underline, strikeout } = face;
	if (
		(font.underline && !(underline && underline.thickness > 0)) ||
		(font.strike && !(strikeout && strikeout.thickness > 0))
	)
		return false;
	const referencePixel = PIXELS_PER_INCH / (720 * zoom);
	const printUnit = CALC_PRINT_UNIT / zoom;
	const em = Math.round(size / referencePixel) / face.unitsPerEm;
	const print = (pixels: number) =>
		Math.sign(pixels) * Math.round((Math.abs(pixels) * referencePixel) / printUnit) * printUnit;
	const end = x + print(Math.floor(width / referencePixel));
	const ink = parseColor(font.color);
	page.save();
	page.strokeColor(ink?.r ?? 0, ink?.g ?? 0, ink?.b ?? 0);
	const stroke = (top: number, thickness: number) => {
		const y = baseline + print(top + Math.floor(thickness / 2));
		page.lineStyle(print(thickness), 0, 0);
		page.op(`${x} ${y} m ${end} ${y} l S`);
	};
	if (font.underline && underline) {
		const offset = -underline.offset * em;
		const height = underline.thickness * em;
		if (font.underline === 'double') {
			const thickness = Math.ceil((2 * height) / 3);
			const top = Math.ceil(offset - height / 2);
			stroke(top, thickness);
			stroke(top + 2 * thickness, thickness);
		} else stroke(Math.ceil(offset), Math.ceil(height));
	}
	if (font.strike && strikeout)
		stroke(Math.ceil(-strikeout.offset * em), Math.ceil(strikeout.thickness * em));
	page.restore();
	return true;
}

export function paintTextDecoration(
	page: PdfVectorPage,
	font: FontView,
	fonts: PdfFontSet,
	x: number,
	baseline: number,
	width: number,
	calc?: { size: number; scale: number },
): void {
	if (calc && paintCalcTextDecoration(page, font, fonts, calc.size, x, baseline, width, calc.scale))
		return;
	for (const offset of [
		...(font.underline ? [font.sizePx * 0.1] : []),
		...(font.underline === 'double' ? [font.sizePx * 0.22] : []),
		...(font.strike ? [-font.sizePx * 0.3] : []),
	]) {
		page.rect(x, baseline + offset, width, font.sizePx * 0.06);
		page.op('f');
	}
}
