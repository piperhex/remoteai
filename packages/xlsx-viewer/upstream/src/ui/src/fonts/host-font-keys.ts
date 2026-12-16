/**
 * What a host font entry is and when two are the same face: the types of the `fonts` option and
 * the light checks `host-fonts.ts` and the framework bindings share (`sameHostFonts` decides
 * whether a binding forwards the option), kept apart so an entry point that only compares or
 * re-exports them does not carry the registration code.
 *
 * @module fonts/host-font-keys
 */
import type { PdfFontFile } from 'ooxml-core/pdf/write';

/** A font file the host serves itself: a `blob:`, base64 `data:` or `http(s):` URL. */
export interface FontUrlSource {
	family: string;
	src: string;
	format?: 'truetype' | 'opentype' | 'woff' | 'woff2';
	weight?: string | number;
	style?: 'normal' | 'italic';
}

/** One font the host supplies (see the module comment). */
export type HostFont = PdfFontFile | FontUrlSource | FontFace;

/** The `fonts` option every product takes; `null` or omitted registers nothing. */
export type HostFontsOption = readonly HostFont[] | null | undefined;

/** Characters that never belong in a family name. */
const UNSAFE = /["\\\n\r;{}<>]/u;
/** Characters that would end the quoted `url("...")` a URL source is placed in. */
const UNSAFE_URL = /["'\\\s(){}<>]/u;
const FONT_DATA_URL = /^data:(?:font|application)\/[a-z0-9+.-]+(?:;charset=[a-z0-9-]+)?;base64,/iu;

/** Whether `value` is a `FontFace` (by shape, so tests and other realms qualify). */
export function isFontFace(value: unknown): value is FontFace {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as FontFace).load === 'function' &&
		typeof (value as FontFace).family === 'string' &&
		'status' in value
	);
}

/** Whether `src` is a URL the helper may hand to `FontFace` (see {@link FontUrlSource}). */
export function isFontSourceUrl(src: string): boolean {
	if (typeof src !== 'string' || !src || UNSAFE_URL.test(src)) return false;
	return src.startsWith('blob:') || FONT_DATA_URL.test(src) || /^https?:\/\/[^\s]+$/iu.test(src);
}

/** Whether `font` is a byte entry (`{ family, data }`). */
export const isHostFontBytes = (font: HostFont): font is PdfFontFile =>
	!isFontFace(font) && 'data' in font && font.data instanceof Uint8Array;
export const isUrl = (font: HostFont): font is FontUrlSource =>
	!isFontFace(font) && typeof (font as FontUrlSource).src === 'string';

const dataIds = new WeakMap<Uint8Array, number>();
let nextDataId = 0;
const dataId = (data: Uint8Array): number => {
	let id = dataIds.get(data);
	if (id === undefined) dataIds.set(data, (id = ++nextDataId));
	return id;
};
const faceIds = new WeakMap<FontFace, number>();
const faceId = (face: FontFace): number => {
	let id = faceIds.get(face);
	if (id === undefined) faceIds.set(face, (id = ++nextDataId));
	return id;
};

export const weightOf = (font: FontUrlSource): string =>
	typeof font.weight === 'number' || typeof font.weight === 'string' ? String(font.weight) : '400';

/** An entry's identity: equal keys are the same face. `null` for an entry that is not usable. */
export function keyOf(font: HostFont): string | null {
	if (isFontFace(font)) return `face:${faceId(font)}`;
	const family = typeof font.family === 'string' ? font.family.trim() : '';
	if (!family || UNSAFE.test(family)) return null;
	if (isHostFontBytes(font)) {
		return `data:${family.toLowerCase()}|${font.bold ? 1 : 0}|${font.italic ? 1 : 0}|${dataId(font.data)}`;
	}
	if (isUrl(font) && isFontSourceUrl(font.src.trim())) {
		const style = font.style === 'italic' ? 'italic' : 'normal';
		return `url:${family.toLowerCase()}|${weightOf(font)}|${style}|${font.src.trim()}`;
	}
	return null;
}

/**
 * Whether two `fonts` values register the same faces: a framework binding forwards the option
 * only when this is false, so a re-render that builds a new array of the same entries (the same
 * bytes, URL or `FontFace`) registers nothing again.
 */
export function sameHostFonts(a: HostFontsOption, b: HostFontsOption): boolean {
	if (a === b) return true;
	const keys = (fonts: HostFontsOption) =>
		(fonts ?? []).flatMap((font) => {
			const key = font ? keyOf(font) : null;
			return key === null ? [] : [key];
		});
	const left = keys(a);
	const right = keys(b);
	return left.length === right.length && left.every((key, index) => key === right[index]);
}
