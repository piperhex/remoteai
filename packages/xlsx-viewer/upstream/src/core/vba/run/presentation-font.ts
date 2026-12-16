import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeLong, officeNumeric, officeText } from './office';
import type { VbaOfficeShape } from './office-documents';
import type { Span } from './word-story';
import { fontFamily, fontWeight, fontSlant, unoFontFlag } from './uno-font';
import type { VbaWireValue } from './wire';

export interface PresentationFont {
	readonly bold: boolean;
	readonly italic: boolean;
	readonly underline: boolean;
	readonly family?: string;
	/** Point size before any automatic fit. */
	readonly size: number;
}

export interface PresentationFontPort {
	/** An absent span addresses the Impress shape defaults. A span addresses
	 * the existing run text, with offsets into the normalized shape string. */
	read(span?: Span): {
		first: PresentationFont;
		mixed: readonly (keyof PresentationFont)[];
		direct: readonly (keyof PresentationFont)[];
	};
	/** A format-only commit must keep the text and its revision token intact. */
	apply?(
		span: Span | undefined,
		patch: Partial<PresentationFont>,
		signal?: AbortSignal,
	): Promise<void> | void;
}

function access(item: VbaOfficeShape, writable: boolean, target: () => Span | undefined) {
	const read = () => {
		const span = target();
		if (!item.font) throw new VbaHostError(438);
		return item.font.read(span);
	};
	return {
		read,
		async apply(patch: Partial<PresentationFont>, signal?: AbortSignal) {
			const span = target();
			if (!writable || !item.font?.apply || signal?.aborted) throw new VbaHostError(70);
			if (span && span.start === span.end) throw new VbaHostError(5);
			const text = item.text;
			const revision = item.revision?.();
			await item.font.apply(span, patch, signal);
			if (signal?.aborted || item.text !== text || item.revision?.() !== revision)
				throw new VbaHostError(424);
		},
	};
}

function size(value: VbaWireValue, impress = false) {
	const pt = officeNumeric(value);
	if (pt < 1 || pt > 4000 || (impress && !Number.isInteger(pt * 10))) throw new VbaHostError(5);
	return Math.round(pt * 100) / 100;
}

const flags = ['Bold', 'Italic', 'Underline'];
export function presentationFont(objects: VbaHostObjects, writable: boolean) {
	objects.defineClass({
		name: 'Font',
		members: [...flags, 'Name', 'Size'].map((name) => ({ name, get: true, let: true })),
	});
	return (item: VbaOfficeShape, target: () => Span) => {
		const { read, apply } = access(item, writable, target);
		const flag = (key: 'bold' | 'italic' | 'underline') => {
			const { first, mixed } = read();
			// PowerPoint returns the first underline and size, even for a mixed range.
			return key !== 'underline' && mixed.includes(key) ? -2 : first[key] ? -1 : 0;
		};
		return objects.add('Font', {
			get: officeGetters({
				Bold: () => officeLong(flag('bold')),
				Italic: () => officeLong(flag('italic')),
				Underline: () => officeLong(flag('underline')),
				Name() {
					const { first, mixed } = read();
					return officeText(mixed.includes('family') ? '' : (first.family ?? ''));
				},
				Size: () => ({ t: 'single', v: read().first.size }),
			}),
			let(member, _args, value, signal) {
				if (member === 'Name') return apply({ family: fontFamily(value) }, signal);
				if (member === 'Size') return apply({ size: size(value) }, signal);
				const key = member === 'Bold' ? 'bold' : member === 'Italic' ? 'italic' : 'underline';
				const n = value.t === 'boolean' ? Number(value.v) : officeIndex(value);
				// msoTriStateToggle on bold/italic clears mixed text. PowerPoint
				// treats every nonzero underline assignment as a request to enable it.
				const on = n === -3 && key !== 'underline' ? flag(key) === 0 : n !== 0;
				return apply({ [key]: on }, signal);
			},
		});
	};
}

const unoKeys = {
	CharWeight: 'bold',
	CharPosture: 'italic',
	CharUnderline: 'underline',
	CharFontName: 'family',
	CharHeight: 'size',
} as const;
export const impressFontMembers = Object.keys(unoKeys).map((name) => ({
	name,
	get: true,
	let: true,
}));

export function impressFont(
	item: VbaOfficeShape,
	writable: boolean,
	target: () => Span | undefined,
) {
	const { read, apply } = access(item, writable, target);
	const property = (key: keyof PresentationFont) => {
		const { first, mixed } = read();
		// Impress resolves an ambiguous cursor value via desktop defaults.
		// Use getPropertyState to detect it without guessing the installed defaults.
		if (mixed.includes(key)) throw new VbaHostError(438);
		return first;
	};
	return {
		getters: {
			CharWeight: () => ({
				t: 'single' as const,
				v: property('bold').bold ? fontWeight.BOLD : fontWeight.NORMAL,
			}),
			CharPosture: () => officeLong(property('italic').italic ? fontSlant.ITALIC : fontSlant.NONE),
			CharUnderline: () => officeLong(property('underline').underline ? 1 : 0),
			CharFontName: () => officeText(property('family').family ?? ''),
			CharHeight: () => ({ t: 'single' as const, v: property('size').size }),
			getPropertyState([arg]: readonly VbaWireValue[]) {
				if (arg?.t !== 'string') throw new VbaHostError(13);
				if (!Object.hasOwn(unoKeys, arg.v)) throw new VbaHostError(438);
				const key = unoKeys[arg.v as keyof typeof unoKeys];
				const { mixed, direct } = read();
				return officeLong(mixed.includes(key) ? 2 : direct.includes(key) ? 0 : 1);
			},
		},
		set(member: string, value: VbaWireValue, signal?: AbortSignal) {
			if (member === 'CharFontName') return apply({ family: fontFamily(value) }, signal);
			if (member === 'CharHeight') return apply({ size: size(value, true) }, signal);
			if (member === 'CharUnderline') {
				const n = officeIndex(value);
				if (n !== 0 && n !== 1) throw new VbaHostError(5);
				return apply({ underline: n === 1 }, signal);
			}
			return apply(unoFontFlag(member, value), signal);
		},
	};
}
