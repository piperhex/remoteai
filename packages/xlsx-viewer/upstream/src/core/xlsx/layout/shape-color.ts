// DrawingML colours of worksheet drawings resolved against the workbook theme.
import { resolveDrawingColor } from '../../drawingml/drawing-color';
import { drawingColorCss } from '../../drawingml/drawing-color-css';
import type { DrawingColor } from '../../drawingml/types';
import { drawingSchemeColors } from '../drawing-theme';
import type { ThemePalette } from '../model';

const CALC_COLOR = { libreOfficeGamma: true } as const;

/** The colour resolved against the workbook theme (hex and alpha). */
export function shapeResolvedColor(
	color: DrawingColor | undefined,
	theme?: ThemePalette,
	calcPrint = false,
) {
	if (!color) return undefined;
	const scheme = drawingSchemeColors(theme);
	return resolveDrawingColor(
		color,
		{ scheme: (name) => scheme[name] },
		calcPrint ? CALC_COLOR : undefined,
	);
}

/** The colour as CSS against the workbook theme, or undefined when it cannot be resolved. */
export function shapeColor(
	color: DrawingColor | undefined,
	theme?: ThemePalette,
	calcPrint = false,
): string | undefined {
	return drawingColorCss(shapeResolvedColor(color, theme, calcPrint));
}
