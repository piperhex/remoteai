import { DRAWING_SYSTEM_COLORS } from '../../drawingml/preset-colors';
import { PIXELS_PER_INCH, TWIPS_PER_INCH } from '../../units/constants';
import type { PixelBox } from '../layout/anchors';
import type { GridMetrics } from '../layout/metrics';
import type { PrintLayout, PrintPage } from '../layout/print-layout';
import type { ThemePalette, Workbook, Worksheet } from '../model';
import { pagePrintsContent } from './print-pages';

export const CALC_PRINT_UNIT = 96 / 2540;
/** The Calc print device rounds the one-point cell inset up to a whole coordinate. */
export const CALC_CELL_PADDING = 36 * CALC_PRINT_UNIT;

/** Calc imports medium and thick borders at 35 and 50 twips. */
export function calcBorderWidth(width: number): number {
	if (width === 2) return 7 / 3;
	if (width === 3) return 10 / 3;
	return width;
}

export function calcCenteredPrintLeft(layout: PrintLayout, width: number): number {
	const { scale, margins, paperWidth } = layout;
	const twipsPerPixel = TWIPS_PER_INCH / PIXELS_PER_INCH;
	// The print rectangle is inclusive, and Calc centers it in whole document twips.
	const start = Math.trunc(Math.round(margins.left * TWIPS_PER_INCH) / scale);
	const last = Math.round(paperWidth * twipsPerPixel) - 1;
	const end = Math.trunc((last - Math.round(margins.right * TWIPS_PER_INCH)) / scale);
	const widthTwips = Math.round(width * twipsPerPixel);
	const origin = start + Math.trunc((end - start + 1 - widthTwips) / 2);
	return Math.trunc((origin * 2540) / TWIPS_PER_INCH) * CALC_PRINT_UNIT * scale;
}

// Colours that differ from the shared DrawingML defaults in Calc's import palette.
const CALC_SYSTEM_COLORS = new Map([
	['scrollBar', '#D4D0C8'],
	['background', '#004E98'],
	['inactiveCaption', '#7A96DF'],
	['menu', '#FFFFFF'],
	['windowFrame', '#000000'],
	['captionText', '#FFFFFF'],
	['activeBorder', '#D4D0C8'],
	['inactiveBorder', '#D4D0C8'],
	['appWorkspace', '#808080'],
	['highlight', '#316AC5'],
	['btnFace', '#ECE9D8'],
	['btnShadow', '#ACA899'],
	['grayText', '#ACA899'],
	['inactiveCaptionText', '#D8E4F8'],
	['3dDkShadow', '#716F64'],
	['3dLight', '#F1EFE2'],
	['hotLight', '#000080'],
	['gradientActiveCaption', '#3D95FF'],
	['gradientInactiveCaption', '#D8E4F8'],
	['menuHighlight', '#316AC5'],
	['menuBar', '#ECE9D8'],
]);

/** Calc resolves system color names for import, even if the workbook supplies a last-used RGB. */
export function calcPrintingTheme(theme: ThemePalette): ThemePalette {
	if (!theme.systemColors) return theme;
	const colors = theme.colors.map((color, index) => {
		const system = theme.systemColors?.[index];
		if (!system || color !== system.rgb) return color;
		const shared = Object.hasOwn(DRAWING_SYSTEM_COLORS, system.name)
			? DRAWING_SYSTEM_COLORS[system.name]
			: undefined;
		return (CALC_SYSTEM_COLORS.get(system.name) ?? shared)?.slice(1) ?? color;
	});
	return colors.every((color, index) => color === theme.colors[index])
		? theme
		: { ...theme, colors };
}

/** Calc skips pages without cell content or intersecting drawing bounds. */
export function calcPrintPages(
	workbook: Workbook,
	sheet: Worksheet,
	metrics: GridMetrics,
	pages: readonly PrintPage[],
	bounds: readonly PixelBox[],
): PrintPage[] {
	const visible: PrintPage[] = [];
	for (const page of pages)
		if (pagePrintsContent(workbook, sheet, metrics, page, bounds))
			visible.push({ ...page, number: visible.length + 1 });
	return visible;
}
