import { PIXELS_PER_INCH } from '../units/constants';

export const CALC_DRAWING_UNIT = PIXELS_PER_INCH / 2540;
export const calcDrawingCoordinate = (pixels: number): number =>
	Math.round(pixels / CALC_DRAWING_UNIT) * CALC_DRAWING_UNIT;

/** Calc stores drawing font heights in hundredths of a millimeter and writes PDF millipoints. */
export function calcDrawingFontSize(pixels: number): number {
	const height = calcDrawingCoordinate(pixels);
	const millipoints = (72 / PIXELS_PER_INCH) * 1000;
	return Math.round(height * millipoints) / millipoints;
}
