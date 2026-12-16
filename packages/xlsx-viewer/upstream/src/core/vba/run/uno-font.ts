import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeLong, officeNumeric, officeReadClass } from './office';
import type { VbaWireObject, VbaWireValue } from './wire';

export const fontWeight = { NORMAL: 100, BOLD: 150 };
export const fontSlant = { NONE: 0, ITALIC: 2 };
export const paragraphAdjust = { LEFT: 0, RIGHT: 1, BLOCK: 2, CENTER: 3, START: 5, END: 6 };

export function fontFamily(value: VbaWireValue) {
	if (value.t !== 'string') throw new VbaHostError(13);
	if (!value.v.trim() || value.v.length > 128 || /[\p{Cc}\p{Cs}]/u.test(value.v))
		throw new VbaHostError(5);
	return value.v;
}

export function unoFontFlag(member: string, value: VbaWireValue) {
	const n = officeNumeric(value);
	if (member === 'CharWeight' && (n === fontWeight.NORMAL || n === fontWeight.BOLD))
		return { bold: n === fontWeight.BOLD };
	if (member === 'CharPosture' && (n === fontSlant.NONE || n === fontSlant.ITALIC))
		return { italic: n === fontSlant.ITALIC };
	throw new VbaHostError(5);
}

/** Static SDK constants only. The optional text namespace belongs to Writer. */
export function unoConstants(
	objects: VbaHostObjects,
	control?: VbaWireObject,
	impress = false,
): VbaWireObject {
	const group = (name: string, fields: Record<string, VbaWireObject | number>) => {
		const kind = 'UnoNamespace' + name;
		officeReadClass(objects, kind, Object.keys(fields));
		return objects.add(kind, {
			get(member) {
				const value = fields[member]!;
				return typeof value === 'number' ? officeLong(value) : value;
			},
		});
	};
	const awt = group('awt', {
		FontWeight: group('FontWeight', fontWeight),
		FontSlant: group('FontSlant', fontSlant),
		...(impress && { FontUnderline: group('FontUnderline', { NONE: 0, SINGLE: 1 }) }),
	});
	const star = group('star', {
		awt,
		...(impress && {
			beans: group('beans', {
				PropertyState: group('PropertyState', {
					DIRECT_VALUE: 0,
					DEFAULT_VALUE: 1,
					AMBIGUOUS_VALUE: 2,
				}),
			}),
		}),
		...(control && {
			text: group('text', { ControlCharacter: control }),
			style: group('style', { ParagraphAdjust: group('ParagraphAdjust', paragraphAdjust) }),
		}),
	});
	return group('com', { sun: group('sun', { star }) });
}
