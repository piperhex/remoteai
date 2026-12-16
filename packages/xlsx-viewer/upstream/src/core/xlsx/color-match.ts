// Whether a cell shows the colour a sort level or colour filter asks for. Excel saves that colour
// as RGB (Data > Sort and Filter by Color write `<fgColor rgb>` in the level's format), resolved
// by its own tint arithmetic; a cell filled with a tinted theme colour must still match it even
// where `applyTint` lands a few steps off Excel (see `layout/tint.ts`: within 3 per channel).
import { parseArgbHex } from '../color/hex-rgb';
import { resolveColor } from './layout/colors';
import type { ConditionalFormatResult } from './layout/types';
import type { Cell, Color, Fill, Workbook } from './model';
import { styleAt } from './styles';

/** The colour of a solid (or patterned) fill, as the style holds it. */
export const SOLID = (fill: Fill | undefined) =>
	fill?.type === 'pattern' && fill.pattern !== 'none' ? (fill.fgColor ?? fill.bgColor) : undefined;

/** How far `applyTint` may land from Excel on one channel (measured, `layout/tint.ts`). */
const TINT_TOLERANCE = 3;

function near(a: string, b: string): boolean {
	const x = parseArgbHex(a);
	const y = parseArgbHex(b);
	return !!x && !!y && x.every((v, i) => Math.abs(v - y[i]!) <= TINT_TOLERANCE);
}

/** `want` (`#RRGGBB`) against the colour a cell shows, `color` as the style holds it. */
function sameColor(workbook: Workbook, color: Color | undefined, want: string, auto?: string) {
	const have = resolveColor(color, workbook.theme, auto)?.toUpperCase();
	if (have === want) return true;
	return !!have && color?.theme !== undefined && !!color.tint && near(have, want);
}

/** Whether the cell's fill (conditional format first) is `want`; `undefined` asks for no fill. */
export function fillMatches(
	workbook: Workbook,
	cell: Cell | undefined,
	cf: ConditionalFormatResult | undefined,
	want: string | undefined,
): boolean {
	const fromCf = SOLID(cf?.style?.fill);
	const color =
		fromCf ?? (cf?.colorScale ? undefined : SOLID(styleAt(workbook, cell?.styleId).fill));
	if (!fromCf && cf?.colorScale) return cf.colorScale.toUpperCase() === want;
	if (!want) return resolveColor(color, workbook.theme) === undefined;
	return sameColor(workbook, color, want);
}

/** Whether the cell's font colour (conditional format first; automatic is black) is `want`. */
export function fontMatches(
	workbook: Workbook,
	cell: Cell | undefined,
	cf: ConditionalFormatResult | undefined,
	want: string,
): boolean {
	const color = cf?.style?.font?.color ?? styleAt(workbook, cell?.styleId).font.color;
	return sameColor(workbook, color, want, '#000000');
}
