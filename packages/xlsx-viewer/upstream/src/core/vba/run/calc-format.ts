import type { CellRange } from '../../xlsx/address';
import { resolveColor } from '../../xlsx/layout/colors';
import { cellFont, fontFamilyName } from '../../xlsx/layout/style-view';
import type { Color } from '../../xlsx/model';
import type { StylePatch } from '../../xlsx/styles';
import { commonProperty, requireBoundedCells } from './excel-values';
import { VbaHostError } from './host-objects';
import { officeIndex, officeLong, officeNumeric, officeText } from './office';
import type { VbaWorksheetPort } from './office-excel';
import { fontFamily, fontSlant, fontWeight, unoFontFlag } from './uno-font';
import { unoCall, unoRead, unoString } from './uno-members';
import type { VbaWireValue } from './wire';

const properties = [
	'CellBackColor',
	'IsCellBackgroundTransparent',
	'CharColor',
	'CharWeight',
	'CharPosture',
	'CharHeight',
	'CharFontName',
	'IsTextWrapped',
];
export const calcFormatMembers = [
	...properties.map((name) => ({ name, get: true, let: true, params: [] })),
	unoRead('getPropertyValue', 'PropertyName'),
	unoCall('setPropertyValue', 'PropertyName', 'Value'),
];

type Style = ReturnType<NonNullable<VbaWorksheetPort['cellStyle']>>;

// UNO uses 0xRRGGBB. Excel's Range.Font.Color packs the bytes in reverse.
function color(source: Color | undefined, { theme }: Style) {
	if (!source || source.auto) return -1;
	const rgb = resolveColor(source, theme);
	if (!rgb) throw new VbaHostError(1004);
	return Number.parseInt(rgb.slice(-6), 16);
}

function field(name: string, source: Style): number | string | boolean {
	const { style, defaultFont, theme } = source;
	const { font, fill } = style;
	switch (name) {
		case 'CellBackColor':
		case 'IsCellBackgroundTransparent':
			if (fill.type !== 'pattern') throw new VbaHostError(1004);
			if (fill.pattern === 'none') return -1;
			if (fill.pattern !== 'solid') throw new VbaHostError(1004);
			return color(fill.fgColor ?? fill.bgColor, source);
		case 'CharColor':
			return color(font.color, source);
		case 'CharWeight':
			return font.bold ? fontWeight.BOLD : fontWeight.NORMAL;
		case 'CharPosture':
			return font.italic ? fontSlant.ITALIC : fontSlant.NONE;
		case 'CharHeight':
			return font.size ?? defaultFont.size ?? 10;
		case 'CharFontName':
			return fontFamilyName(cellFont(font, defaultFont), theme);
		case 'IsTextWrapped':
			return !!style.alignment?.wrapText;
		default:
			throw new VbaHostError(438);
	}
}

function read(sheet: VbaWorksheetPort, area: CellRange, name: string): VbaWireValue {
	if (!sheet.cellStyle || !properties.includes(name)) throw new VbaHostError(438);
	let first: Style | undefined;
	const raw = commonProperty(area, (row, col) => {
		const source = sheet.cellStyle!(row, col);
		first ??= source;
		return field(name, source);
	});
	// A mixed Calc range reads as its property default. In particular,
	// two different solid backgrounds also report transparent.
	const number = raw.t === 'double' ? raw.v : undefined;
	switch (name) {
		case 'CharHeight':
			return { t: 'single', v: number ?? first!.defaultFont.size ?? 10 };
		case 'CharWeight':
			return { t: 'single', v: number ?? fontWeight.NORMAL };
		case 'CharPosture':
			return officeLong(number ?? fontSlant.NONE);
		case 'CharFontName':
			return raw.t === 'string'
				? raw
				: officeText(fontFamilyName(first!.defaultFont, first!.theme));
		case 'IsCellBackgroundTransparent':
			return { t: 'boolean', v: number === undefined || number === -1 };
		case 'IsTextWrapped':
			return { t: 'boolean', v: raw.t === 'boolean' && raw.v };
		default:
			return officeLong(number ?? -1);
	}
}

function flag(value: VbaWireValue) {
	return value.t === 'boolean' ? value.v : officeIndex(value) !== 0;
}

function patch(
	name: string,
	value: VbaWireValue,
	background: () => VbaWireValue,
): StylePatch | undefined {
	switch (name) {
		case 'CellBackColor':
		case 'CharColor': {
			const n = officeIndex(value);
			if (n < -1 || n > 0xffffff) throw new VbaHostError(5);
			const rgb = 'FF' + n.toString(16).toUpperCase().padStart(6, '0');
			if (name === 'CharColor') return { font: { color: n === -1 ? { auto: true } : { rgb } } };
			return {
				fill:
					n === -1
						? { type: 'pattern', pattern: 'none' }
						: { type: 'pattern', pattern: 'solid', fgColor: { rgb } },
			};
		}
		case 'IsCellBackgroundTransparent': {
			if (flag(value)) return { fill: { type: 'pattern', pattern: 'none' } };
			const current = background();
			if (current.t === 'long' && current.v !== -1) return;
			return { fill: { type: 'pattern', pattern: 'solid', fgColor: { rgb: 'FFFFFFFF' } } };
		}
		case 'CharWeight':
		case 'CharPosture':
			return { font: unoFontFlag(name, value) };
		case 'CharHeight': {
			const points = Math.round(officeNumeric(value) * 20);
			if (points < 20 || points > 8191) throw new VbaHostError(5);
			return { font: { size: points / 20 } };
		}
		case 'CharFontName': {
			const family = fontFamily(value);
			if (family.length > 31) throw new VbaHostError(5);
			// patchStyle clears an inherited theme scheme for an explicit face.
			return { font: { name: family, scheme: undefined as never } };
		}
		case 'IsTextWrapped':
			return { alignment: { wrapText: flag(value) } };
		default:
			throw new VbaHostError(438);
	}
}

export function calcFormat(sheet: VbaWorksheetPort, current: () => CellRange) {
	const get = (name: string) => read(sheet, current(), name);
	return {
		getters: {
			...Object.fromEntries(properties.map((name) => [name, () => get(name)])),
			getPropertyValue: ([name]: readonly VbaWireValue[]) => get(unoString(name)),
		},
		set(name: string, value: VbaWireValue) {
			if (!sheet.applyStyle || !properties.includes(name)) throw new VbaHostError(438);
			const area = current();
			requireBoundedCells(area);
			const update = patch(name, value, () => read(sheet, area, 'CellBackColor'));
			if (update) sheet.applyStyle(area, update);
		},
	};
}
