// Excel's print-device line heights, measured from its native PDF export (issue #710).

/**
 * Points one line of a regular 11 pt font takes in Excel's printed rows. Excel recomputes
 * automatic rows for the printer, so a row of n lines prints n times this value (Calibri:
 * 14.52, 29.04, 43.56, 58.08 pt for 1 to 4 lines), and lines inside a wrapped cell are this far
 * apart. Only measured fonts are listed; others keep the screen line heights.
 */
const PRINT_LINE_POINTS = new Map([
	['calibri', 14.52],
	['aptos narrow', 15.24],
]);

/** Excel's printed line height (points) for a font, when it is known. */
export function printLinePoints(
	family: string,
	sizePt: number,
	bold: boolean,
	italic: boolean,
): number | undefined {
	if (bold || italic || Math.abs(sizePt - 11) > 1e-6) return undefined;
	return PRINT_LINE_POINTS.get(family.trim().toLowerCase());
}

/**
 * Excel's printed standard row for a default font, measured from its native PDF export: the
 * 600 dpi device units it prints for the screen pixels of that row. Excel prints an automatic
 * row at its screen height in pixels times this ratio, rounded to whole device units (Calibri
 * 11 and Arial 10: 20 px print as 121 units, 14.52 pt; 23 px, a Calibri 13 row, as 139 units,
 * 16.68 pt).
 */
const PRINT_STANDARD_ROWS = new Map([
	['calibri 11', { units: 121, pixels: 20 }],
	['calibri 10.5', { units: 116, pixels: 19 }],
	['aptos narrow 11', { units: 127, pixels: 20 }],
	['arial 10', { units: 121, pixels: 20 }],
]);

const PRINT_UNITS_PER_INCH = 600;

/**
 * The printed height (points) of a row `screenPoints` high on screen, in a sheet whose default
 * font is `family` at `sizePt`; undefined when that font has not been measured. Excel prints an
 * authored height the same way, from its fractional screen pixels (a 12.95 pt Calibri 11 row
 * prints as 104 units, 12.48 pt; a 20 pt one as 161 units, 19.32 pt).
 */
export function printAutomaticRowPoints(
	screenPoints: number,
	family: string,
	sizePt: number,
	bold: boolean,
	italic: boolean,
): number | undefined {
	if (bold || italic) return undefined;
	const standard = PRINT_STANDARD_ROWS.get(`${family.trim().toLowerCase()} ${sizePt}`);
	if (!standard) return undefined;
	const units = Math.round((screenPoints / 0.75) * (standard.units / standard.pixels));
	return (units * 72) / PRINT_UNITS_PER_INCH;
}
