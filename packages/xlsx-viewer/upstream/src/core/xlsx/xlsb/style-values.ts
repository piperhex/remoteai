import type { BorderStyle, Color, PatternType, UnderlineStyle } from '../model';
import type { XlsbColor } from './records';

/** A model colour; automatic colours are left unset so the default applies. */
export function toColor(color: XlsbColor): Color | undefined {
	const tint = color.tint ? { tint: color.tint } : {};
	if (color.kind === 'theme') return { theme: color.index, ...tint };
	if (color.kind === 'rgb') {
		const alpha = color.alpha.toString(16).padStart(2, '0').toUpperCase();
		return { rgb: `${alpha}${color.rgb}`, ...tint };
	}
	if (color.kind === 'indexed') return { indexed: color.index, ...tint };
	return undefined;
}

export const UNDERLINES: Readonly<Record<number, UnderlineStyle>> = {
	1: 'single',
	2: 'double',
	0x21: 'singleAccounting',
	0x22: 'doubleAccounting',
};

export const PATTERNS: readonly PatternType[] = [
	'none',
	'solid',
	'mediumGray',
	'darkGray',
	'lightGray',
	'darkHorizontal',
	'darkVertical',
	'darkDown',
	'darkUp',
	'darkGrid',
	'darkTrellis',
	'lightHorizontal',
	'lightVertical',
	'lightDown',
	'lightUp',
	'lightGrid',
	'lightTrellis',
	'gray125',
	'gray0625',
];

export const BORDER_STYLES: readonly (BorderStyle | undefined)[] = [
	undefined,
	'thin',
	'medium',
	'dashed',
	'dotted',
	'thick',
	'double',
	'hair',
	'mediumDashed',
	'dashDot',
	'mediumDashDot',
	'dashDotDot',
	'mediumDashDotDot',
	'slantDashDot',
];
