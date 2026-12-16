import type { Border, Color, DifferentialStyle, Font, PatternType } from '../model';
import { builtinFormat } from '../read/builtin-formats';
import { patternFill } from '../read/style-parts';
import { Cursor, XlsbError } from './records';
import { BORDER_STYLES, PATTERNS, toColor, UNDERLINES } from './style-values';

const EDGES = ['top', 'bottom', 'left', 'right', 'diagonal'] as const;

/** BrtDXF stores a sparse list of XFProp overrides. Absent properties inherit the cell style. */
export function readDxf(
	cursor: Cursor,
	formats: ReadonlyMap<number, string>,
	warn: (message: string) => void,
): DifferentialStyle {
	cursor.skip(4); // BrtDXF flags and XFProps reserved field
	const count = cursor.u16();
	const font: Font = {};
	const border: Border = {};
	let pattern: PatternType | undefined;
	let foreground: Color | undefined;
	let background: Color | undefined;
	let format: number | undefined;
	let partial = false;
	const style: DifferentialStyle = {};
	for (let i = 0; i < count; i++) {
		const key = cursor.u16();
		const size = cursor.u16();
		if (size < 4) throw new XlsbError('Invalid XFProp size.');
		const value = new Cursor(cursor.bytes(size - 4), 'XFProp');
		const side = EDGES[key - 6];
		if (side) {
			const color = toColor(value.color());
			const line = BORDER_STYLES[value.u16()];
			if (line) border[side] = color ? { style: line, color } : { style: line };
			else partial = true;
			continue;
		}
		switch (key) {
			case 0:
				pattern = PATTERNS[value.u8()];
				if (!pattern) partial = true;
				break;
			case 1:
				foreground = toColor(value.color());
				break;
			case 2:
				background = toColor(value.color());
				break;
			case 5:
				font.color = toColor(value.color()) ?? { auto: true };
				break;
			case 0x0d:
				border.diagonalUp = value.u8() !== 0;
				break;
			case 0x0e:
				border.diagonalDown = value.u8() !== 0;
				break;
			case 0x18:
				font.name = value.chars(value.u16());
				break;
			case 0x19:
				font.bold = value.u16() >= 700;
				break;
			case 0x1a: {
				const underline = UNDERLINES[value.u16()];
				if (underline) font.underline = underline;
				else partial = true;
				break;
			}
			case 0x1b: {
				const script = value.u16();
				if (script === 1) font.vertAlign = 'superscript';
				else if (script === 2) font.vertAlign = 'subscript';
				else partial = true;
				break;
			}
			case 0x1c:
				font.italic = value.u8() !== 0;
				break;
			case 0x1d:
				font.strike = value.u8() !== 0;
				break;
			case 0x23:
				font.family = value.u8();
				break;
			case 0x24:
				font.size = value.u32() / 20;
				break;
			case 0x25: {
				const scheme = value.u8();
				if (scheme === 1) font.scheme = 'major';
				if (scheme === 2) font.scheme = 'minor';
				break;
			}
			case 0x26:
				style.numFmt = value.chars(value.u16());
				break;
			case 0x29:
				format = value.u16();
				break;
			default:
				partial = true;
		}
	}
	if (format !== undefined && style.numFmt === undefined) {
		const code = formats.get(format) ?? builtinFormat(format);
		if (code !== undefined) style.numFmt = code;
		else partial = true;
	}
	if (Object.keys(font).length) style.font = font;
	if (Object.keys(border).length) style.border = border;
	if (pattern || foreground || background)
		style.fill = patternFill(pattern, foreground, background, true);
	if (partial || cursor.remaining)
		warn('Some differential style properties could not be imported.');
	return style;
}
