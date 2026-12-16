/**
 * `OS/2` `xAvgCharWidth` of the Office fonts whose free metric-compatible stand-ins store another
 * value: Liberation, Carlito and Caladea average every glyph they have (`OS/2` version 3 and
 * later), so their value is not the one Word reads from the original font. Read with fontTools
 * from the Windows 11 fonts, in 2048ths of an em, as regular, bold, italic and bold italic.
 *
 * @module text/font-metrics/average-char-width
 */

const AVERAGE_CHAR_WIDTHS: ReadonlyMap<string, readonly [number, number, number, number]> = new Map(
	[
		['times new roman', [821, 874, 823, 844]],
		['arial', [904, 980, 904, 980]],
		['courier new', [1229, 1229, 1229, 1229]],
		['calibri', [1067, 1098, 1067, 1099]],
		['cambria', [1260, 1228, 1111, 1198]],
	],
);

/**
 * The average character width (em) an Office font stores, for the fonts whose stand-ins store
 * another one, else `undefined`. Matching ignores case.
 */
export function officeAverageCharWidthEm(
	family: string | undefined,
	bold = false,
	italic = false,
): number | undefined {
	const widths = family ? AVERAGE_CHAR_WIDTHS.get(family.trim().toLowerCase()) : undefined;
	const width = widths?.[(bold ? 1 : 0) + (italic ? 2 : 0)];
	return width === undefined ? undefined : width / 2048;
}
