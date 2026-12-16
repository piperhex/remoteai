import { encodeXstring } from '../../xml/xstring';

export const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

/**
 * Encodes text for a SpreadsheetML string (`ST_Xstring`): characters XML cannot carry (and `\r`)
 * become `_xHHHH_`, and an underscore that would read as an escape is itself escaped as `_x005F_`.
 * The reader decodes it with `decodeEscapes`.
 */
export const encodeEscapes = (text: string): string =>
	encodeXstring(text, { carriageReturn: true });

// `xml/xml-chars` stripNonXml, kept here: the writers load this module without the XML DOM, and
// importing the shared one would cost every reader entry a chunk of its own.
const NON_XML = /[\0-\b\v\f\x0E-\x1F\uFFFE\uFFFF\uD800-\uDFFF]/gu;
const stripNonXml = (text: string): string => text.replace(NON_XML, '');

// One pass over the text decides whether it needs work: markup characters, or a character XML
// cannot carry (C0 controls, U+FFFE, U+FFFF, surrogates; paired ones are kept by the strip).
function needsTextEscape(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c === 38 /* & */ || c === 60 /* < */ || c === 62 /* > */) return true;
		if (c < 32 && c !== 9 && c !== 10 && c !== 13) return true;
		if (c >= 0xfffe || (c >= 0xd800 && c <= 0xdfff)) return true;
	}
	return false;
}

function needsAttrEscape(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c < 32 || c === 34 /* " */ || c === 38 /* & */ || c === 60 /* < */ || c === 62 /* > */)
			return true;
		if (c >= 0xfffe || (c >= 0xd800 && c <= 0xdfff)) return true;
	}
	return false;
}

/** Escapes element text; characters XML cannot carry are dropped. */
export const escapeText = (text: string): string =>
	needsTextEscape(text)
		? stripNonXml(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
		: text;

/** Escapes an attribute value (including newlines and tabs, which would be normalised). */
export const escapeAttr = (text: string): string =>
	needsAttrEscape(text)
		? stripNonXml(text)
				.replace(/&/g, '&amp;')
				.replace(/</g, '&lt;')
				.replace(/>/g, '&gt;')
				.replace(/"/g, '&quot;')
				.replace(/\r/g, '&#13;')
				.replace(/\n/g, '&#10;')
				.replace(/\t/g, '&#9;')
		: text;

/** An `ST_Xstring` attribute value or element text: encoded, then escaped (`undefined` kept). */
export function xstring(text: string): string;
export function xstring(text: string | undefined): string | undefined;
export function xstring(text: string | undefined): string | undefined {
	return text === undefined ? undefined : encodeXstring(text);
}

export type AttrValue = string | number | boolean | undefined;

/** ` a="1" b="x"` for the defined entries; booleans become `1`/`0`. */
export function attrs(values: Record<string, AttrValue>): string {
	let out = '';
	for (const [name, value] of Object.entries(values)) {
		if (value === undefined) continue;
		const text =
			typeof value === 'boolean'
				? value
					? '1'
					: '0'
				: typeof value === 'number'
					? num(value)
					: value;
		out += ` ${name}="${escapeAttr(text)}"`;
	}
	return out;
}

/** An element: self-closing when it has no content. */
export const el = (name: string, values: Record<string, AttrValue> = {}, content = ''): string =>
	content ? `<${name}${attrs(values)}>${content}</${name}>` : `<${name}${attrs(values)}/>`;

/** A number as SpreadsheetML writes it (shortest round-trip form). */
export const num = (value: number): string => (Object.is(value, -0) ? '0' : String(value));

/** `<t>` text with `xml:space="preserve"` when whitespace would otherwise be trimmed. */
export function tElement(text: string, name = 't'): string {
	const encoded = escapeText(encodeEscapes(text));
	const preserve = /^\s|\s$|\n|\t/.test(text) ? ' xml:space="preserve"' : '';
	return `<${name}${preserve}>${encoded}</${name}>`;
}

const MAIN_NS = ' xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';

/**
 * Removes the SpreadsheetML default namespace declaration from a fragment's first tag; kept
 * fragments are serialized standalone and inherit it again from the part's root.
 */
export function inlineFragment(xml: string): string {
	const end = xml.indexOf('>');
	if (end < 0) return xml;
	const head = xml.slice(0, end);
	return head.includes(MAIN_NS) ? head.replace(MAIN_NS, '') + xml.slice(end) : xml;
}
