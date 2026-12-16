/**
 * The host's `fonts` as `@font-face` rules, for a document that cannot see the page's
 * `FontFaceSet`: Excel's print frame (written as HTML), PowerPoint's slide images (an SVG
 * `foreignObject`) and its vector print document. A byte entry becomes a `data:` source (the bytes
 * are already on the page; nothing is fetched), a URL entry keeps its URL, and a `FontFace` is left
 * out, since its bytes cannot be read back.
 *
 * @module fonts/host-font-css
 */
import { encodeBase64 } from 'ooxml-core/digest';
import { isFontFace, isFontSourceUrl, isHostFontBytes, type HostFont } from './host-font-keys';

/** Characters that would end the quoted family or the `<style>` the rules are placed in. */
const UNSAFE = /["\\\n\r;{}<>]/u;

const FORMATS = new Set(['truetype', 'opentype', 'woff', 'woff2']);

/** The CSS `format()` and media type a font file's signature names. */
function formatOf(data: Uint8Array): { format: string; mime: string } {
	const tag = String.fromCharCode(...data.subarray(0, 4));
	if (tag === 'wOF2') return { format: 'woff2', mime: 'font/woff2' };
	if (tag === 'wOFF') return { format: 'woff', mime: 'font/woff' };
	if (tag === 'OTTO') return { format: 'opentype', mime: 'font/otf' };
	return { format: 'truetype', mime: 'font/ttf' };
}

/** Base64 of each byte entry, once (a print or an export may ask for the same file often). */
const encoded = new WeakMap<Uint8Array, string>();
function base64Of(data: Uint8Array): string {
	let text = encoded.get(data);
	if (text === undefined) encoded.set(data, (text = encodeBase64(data)));
	return text;
}

/** One entry's `@font-face` rule, or `''` for a `FontFace` or an entry CSS cannot carry safely. */
export function hostFontFaceRule(font: HostFont): string {
	if (isFontFace(font)) return '';
	const family = typeof font.family === 'string' ? font.family.trim() : '';
	if (!family || UNSAFE.test(family)) return '';
	let src: string;
	let weight: string;
	let style: string;
	if (isHostFontBytes(font)) {
		if (!font.data.length) return '';
		const { format, mime } = formatOf(font.data);
		src = `url("data:${mime};base64,${base64Of(font.data)}") format("${format}")`;
		weight = font.bold ? '700' : '400';
		style = font.italic ? 'italic' : 'normal';
	} else {
		const url = font.src.trim();
		if (!isFontSourceUrl(url)) return '';
		const format = font.format && FORMATS.has(font.format) ? ` format("${font.format}")` : '';
		src = `url("${url}")${format}`;
		weight =
			typeof font.weight === 'number' || typeof font.weight === 'string'
				? String(font.weight)
				: '400';
		if (!/^[a-z0-9 ]+$/iu.test(weight)) return '';
		style = font.style === 'italic' ? 'italic' : 'normal';
	}
	return `@font-face {\n\tfont-family: "${family}";\n\tsrc: ${src};\n\tfont-weight: ${weight};\n\tfont-style: ${style};\n\tfont-display: swap;\n}`;
}

/** The rules of every entry CSS can carry, in order, once each. */
export function hostFontFaceRules(fonts: readonly HostFont[] | null | undefined): string[] {
	return [...new Set((fonts ?? []).map(hostFontFaceRule).filter(Boolean))];
}

/** {@link hostFontFaceRules} as one stylesheet text, or `''`. */
export function hostFontFaceCss(fonts: readonly HostFont[] | null | undefined): string {
	return hostFontFaceRules(fonts).join('\n');
}
