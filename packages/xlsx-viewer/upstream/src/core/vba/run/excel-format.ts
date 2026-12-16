import { parseArgbHex, rgbToUpperHex } from '../../color/hex-rgb';
import type { CellRange } from '../../xlsx/address';
import { resolveColor } from '../../xlsx/layout/colors';
import { cellFont, fontFamilyName } from '../../xlsx/layout/style-view';
import type { Color, UnderlineStyle } from '../../xlsx/model';
import type { StylePatch } from '../../xlsx/styles';
import { editAreas } from './excel-areas';
import { commonProperty } from './excel-values';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeNumeric, officeLong } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

export const underlineConstants = {
	xlUnderlineStyleNone: -4142,
	xlUnderlineStyleSingle: 2,
	xlUnderlineStyleDouble: -4119,
	xlUnderlineStyleSingleAccounting: 4,
	xlUnderlineStyleDoubleAccounting: 5,
};
const underlineCodes: Record<UnderlineStyle, number> = {
	single: underlineConstants.xlUnderlineStyleSingle,
	double: underlineConstants.xlUnderlineStyleDouble,
	singleAccounting: underlineConstants.xlUnderlineStyleSingleAccounting,
	doubleAccounting: underlineConstants.xlUnderlineStyleDoubleAccounting,
};
// patchStyle removes keys with explicit undefined, as for the ribbon's font controls.
const UNSET = undefined as never;
const fontMembers = ['Name', 'Size', 'Bold', 'Italic', 'Strikethrough', 'Underline', 'Color'];

export function defineFormatClasses(objects: VbaHostObjects) {
	for (const name of ['Font', 'Interior']) {
		const fields = name === 'Font' ? fontMembers : ['Color'];
		objects.defineClass({
			name,
			members: [
				...fields.map((name) => ({ name, get: true, let: true, params: [] })),
				{ name: 'Parent', get: true, params: [] },
				{ name: 'Application', get: true, params: [] },
			],
		});
	}
}

function numeric(value: VbaWireValue): number {
	if (value.t === 'string') {
		const text = value.v.trim();
		if (text.length > 64 || !/^[+0-9.eE-]+$/.test(text) || !Number.isFinite(Number(text)))
			throw new VbaHostError(1004);
		return Number(text);
	}
	if (value.t === 'currency') return Number(value.v) / 10000;
	if (value.t === 'longlong') return Number(value.v);
	if (value.t === 'decimal') return Number(value.v) / 10 ** value.s;
	return officeNumeric(value);
}

function flag(value: VbaWireValue): boolean {
	if (value.t === 'boolean') return value.v;
	if (value.t === 'empty') return false;
	if (value.t === 'string') {
		if (value.v.length <= 5 && /^(true|false)$/i.test(value.v)) return value.v.length === 4;
		throw new VbaHostError(1004);
	}
	return numeric(value) !== 0;
}

function underline(value: VbaWireValue): UnderlineStyle {
	if (value.t === 'boolean') return value.v ? 'single' : UNSET;
	const code = Math.trunc(numeric(value));
	if (code === 1 || code === underlineConstants.xlUnderlineStyleNone) return UNSET;
	if (code === 3) return 'double';
	for (const [style, number] of Object.entries(underlineCodes))
		if (number === code) return style as UnderlineStyle;
	throw new VbaHostError(1004);
}

function color(value: VbaWireValue, font: boolean): Color {
	const number = numeric(value);
	const low = Math.floor(number);
	// Color is converted to a Long, including ties to even.
	const n = number - low === 0.5 && low % 2 === 0 ? low : Math.round(number);
	if (n < -2147483648 || n > 2147483647) throw new VbaHostError(1004);
	if (font && n === -1) return { auto: true };
	// Excel packs RGB with red in the least significant byte.
	return { rgb: 'FF' + rgbToUpperHex([n & 255, (n >>> 8) & 255, (n >>> 16) & 255]).slice(1) };
}

function patch(field: string, value: VbaWireValue): StylePatch | undefined {
	switch (field) {
		case 'Name':
			if (value.t !== 'string') throw new VbaHostError(13);
			if (value.v.length > 31 || Array.from(value.v).some((c) => c.charCodeAt(0) < 32))
				throw new VbaHostError(1004);
			if (!value.v) return undefined;
			return { font: { name: value.v, scheme: UNSET } };
		case 'Size': {
			const points = numeric(value);
			const twips = Math.round(points * 20);
			if (!(twips >= 20 && twips <= 8191)) throw new VbaHostError(1004);
			return { font: { size: twips / 20 } };
		}
		case 'Bold':
			return { font: { bold: flag(value) } };
		case 'Italic':
			return { font: { italic: flag(value) } };
		case 'Strikethrough':
			return { font: { strike: flag(value) } };
		case 'Underline':
			return { font: { underline: underline(value) } };
		case 'Color':
			return { font: { color: color(value, true) } };
		case 'Fill':
			return { fill: { type: 'pattern', pattern: 'solid', fgColor: color(value, false) } };
		case 'WrapText':
			return { alignment: { wrapText: flag(value) } };
		default:
			throw new VbaHostError(438);
	}
}

type Style = ReturnType<NonNullable<VbaWorksheetPort['cellStyle']>>;

function readStyle({ style, defaultFont, theme }: Style, field: string): number | boolean | string {
	const { font } = style;
	switch (field) {
		case 'Name':
			return fontFamilyName(cellFont(font, defaultFont), theme);
		case 'Size':
			return font.size ?? defaultFont.size ?? 11;
		case 'Bold':
			return !!font.bold;
		case 'Italic':
			return !!font.italic;
		case 'Strikethrough':
			return !!font.strike;
		case 'Underline':
			return font.underline
				? underlineCodes[font.underline]
				: underlineConstants.xlUnderlineStyleNone;
		case 'WrapText':
			return !!style.alignment?.wrapText;
		default:
			throw new VbaHostError(438);
	}
}

function colorSource(style: Style['style'], interior: boolean): Color | undefined {
	if (!interior) return style.font.color;
	const { fill } = style;
	if (fill.type !== 'pattern') throw new VbaHostError(1004);
	if (fill.pattern === 'none') return undefined;
	return fill.pattern === 'solid' ? (fill.fgColor ?? fill.bgColor) : fill.bgColor;
}

// A theme or indexed color differs from an explicit RGB value even if
// both currently resolve to the same display color.
function colorKey(source: Color | undefined): string {
	if (source?.rgb !== undefined)
		return 'rgb:' + source.rgb.slice(-6).toUpperCase() + ':' + (source.tint ?? 0);
	if (source?.theme !== undefined) return 'theme:' + source.theme + ':' + (source.tint ?? 0);
	if (source?.indexed !== undefined) return 'index:' + source.indexed + ':' + (source.tint ?? 0);
	return 'auto';
}

export function rangeFormat(
	objects: VbaHostObjects,
	sheet: VbaWorksheetPort,
	areas: readonly CellRange[],
	common: (read: (piece: CellRange) => VbaWireValue) => VbaWireValue,
	input: { readOnly(): boolean },
	application: () => VbaWireObject,
	parent: () => VbaWireObject,
) {
	const read = (field: string): VbaWireValue => {
		if (!sheet.cellStyle) throw new VbaHostError(438);
		if (field === 'Color' || field === 'Fill') {
			const interior = field === 'Fill';
			let color: number | undefined;
			const result = common((area) =>
				commonProperty(area, (r, c) => {
					const { style, theme } = sheet.cellStyle!(r, c);
					const source = colorSource(style, interior);
					if (color === undefined) {
						const rgb = parseArgbHex(
							resolveColor(source, theme) ?? (interior ? 'FFFFFF' : '000000'),
						)!;
						color = rgb[0] | (rgb[1] << 8) | (rgb[2] << 16);
					}
					return colorKey(source);
				}),
			);
			if (result.t === 'null') return interior ? { t: 'double', v: 0 } : result;
			return { t: 'double', v: color! };
		}
		const value = common((area) =>
			commonProperty(area, (r, c) => readStyle(sheet.cellStyle!(r, c), field)),
		);
		return field === 'Underline' && value.t === 'double' ? officeLong(value.v) : value;
	};
	const write = (field: string, value: VbaWireValue) => {
		if (input.readOnly()) throw new VbaHostError(1004);
		if (!sheet.applyStyle) throw new VbaHostError(438);
		const update = patch(field, value);
		if (update) editAreas(sheet, areas, (area) => sheet.applyStyle!(area, update));
	};
	const object = (name: 'Font' | 'Interior') => {
		const field = (key: string) => (name === 'Interior' ? 'Fill' : key);
		return objects.add(name, {
			get: (key) =>
				key === 'Application' ? application() : key === 'Parent' ? parent() : read(field(key)),
			let: (key, _args, value) => write(field(key), value),
		});
	};
	return {
		getters: {
			Font: () => object('Font'),
			Interior: () => object('Interior'),
			WrapText: () => read('WrapText'),
			ClearFormats: (): VbaWireValue => {
				if (input.readOnly()) throw new VbaHostError(1004);
				if (!sheet.clearFormats) throw new VbaHostError(438);
				editAreas(sheet, areas, (area) => sheet.clearFormats!(area));
				return { t: 'boolean', v: true };
			},
		},
		setWrap: (value: VbaWireValue) => write('WrapText', value),
	};
}
