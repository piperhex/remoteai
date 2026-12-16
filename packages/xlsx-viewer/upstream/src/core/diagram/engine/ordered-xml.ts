/**
 * Minimal document-order XML reader for DiagramML layout definitions.
 *
 * The package-wide fast-xml-parser configuration drops the interleaving of
 * differently-named siblings (it groups children into one array per tag), but
 * a `dgm:layoutNode` body is an ordered sequence: a `dgm:forEach` between two
 * `dgm:layoutNode`s decides where the iterated shapes sit among their
 * siblings, which in turn decides a `lin` algorithm's placement order. This
 * reader keeps that order. It only needs elements and attributes (layout
 * definitions carry no mixed text content that the engine consumes), strips
 * namespace prefixes, and decodes the five predefined XML entities plus
 * numeric character references in attribute values.
 */

/** One element in document order, named by its local name (prefix removed). */
export interface OrderedXmlElement {
	name: string;
	attrs: Record<string, string>;
	children: OrderedXmlElement[];
}

const ENTITY: Record<string, string> = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
};

const NON_ASCII_NAME = /[\p{L}\p{N}\p{M}]/u;

function decodeEntities(value: string): string {
	if (!value.includes('&')) return value;
	return value.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/gu, (whole, body: string) => {
		if (body.startsWith('#x')) {
			return String.fromCodePoint(Number.parseInt(body.slice(2), 16));
		}
		if (body.startsWith('#')) {
			return String.fromCodePoint(Number.parseInt(body.slice(1), 10));
		}
		// `body` is file-supplied; `&constructor;` must stay as written.
		return Object.hasOwn(ENTITY, body) ? (ENTITY[body] ?? whole) : whole;
	});
}

function localName(qualified: string): string {
	const colon = qualified.indexOf(':');
	return colon >= 0 ? qualified.slice(colon + 1) : qualified;
}

function isNameCharCode(code: number): boolean {
	if (
		(code >= 97 && code <= 122) || // a-z
		(code >= 65 && code <= 90) || // A-Z
		(code >= 48 && code <= 58) || // 0-9 and ':'
		code === 95 || // _
		code === 45 || // -
		code === 46 // .
	) {
		return true;
	}
	return code >= 0x80 && NON_ASCII_NAME.test(String.fromCharCode(code));
}

function isSpaceCode(code: number): boolean {
	return code === 32 || code === 9 || code === 10 || code === 13;
}

/**
 * Attributes of one start tag in `source[start..end]`. A linear, hand-written
 * scan rather than a regex: `name\s*=\s*"value"` patterns with overlapping
 * quantifiers backtrack polynomially on crafted input (CodeQL
 * js/polynomial-redos), and this reader runs on untrusted deck XML.
 */
function parseAttributes(source: string, start: number, end: number): Record<string, string> {
	const attrs: Record<string, string> = {};
	let i = start;
	while (i < end) {
		while (i < end && !isNameCharCode(source.charCodeAt(i))) {
			i++;
		}
		const nameStart = i;
		while (i < end && isNameCharCode(source.charCodeAt(i))) {
			i++;
		}
		if (i === nameStart) {
			continue;
		}
		const nameEnd = i;
		while (i < end && isSpaceCode(source.charCodeAt(i))) {
			i++;
		}
		if (i >= end || source.charCodeAt(i) !== 61) {
			continue;
		}
		i++;
		while (i < end && isSpaceCode(source.charCodeAt(i))) {
			i++;
		}
		if (i >= end) {
			break;
		}
		const quote = source.charCodeAt(i);
		if (quote !== 34 && quote !== 39) {
			continue;
		}
		const close = source.indexOf(quote === 34 ? '"' : "'", i + 1);
		if (close < 0 || close >= end) {
			break;
		}
		const value = source.slice(i + 1, close);
		i = close + 1;
		const name = source.slice(nameStart, nameEnd);
		if (name.charCodeAt(0) === 120 && (name === 'xmlns' || name.startsWith('xmlns:'))) {
			continue;
		}
		attrs[localName(name)] = decodeEntities(value);
	}
	return attrs;
}

/** Index of the `>` closing a tag that starts at `from`, skipping quoted values. */
function tagEnd(xml: string, from: number): number {
	const len = xml.length;
	let quote = 0;
	for (let i = from; i < len; i++) {
		const code = xml.charCodeAt(i);
		if (quote !== 0) {
			if (code === quote) {
				quote = 0;
			}
		} else if (code === 34 || code === 39) {
			quote = code;
		} else if (code === 62) {
			return i;
		}
	}
	return -1;
}

/**
 * Parse `xml` and return its document element, or `undefined` when the text
 * holds no element at all. Comments, processing instructions, CDATA sections
 * and DOCTYPE declarations are skipped. Linear in the input length.
 */
export function parseOrderedXml(xml: string): OrderedXmlElement | undefined {
	const root: OrderedXmlElement = { name: '#document', attrs: {}, children: [] };
	const stack: OrderedXmlElement[] = [root];
	const len = xml.length;
	let i = xml.indexOf('<');
	while (i >= 0 && i < len) {
		const first = xml.charCodeAt(i + 1);
		if (first === 33) {
			if (xml.startsWith('<!--', i)) {
				const close = xml.indexOf('-->', i + 4);
				i = close < 0 ? -1 : xml.indexOf('<', close + 3);
				continue;
			}
			if (xml.startsWith('<![CDATA[', i)) {
				const close = xml.indexOf(']]>', i + 9);
				i = close < 0 ? -1 : xml.indexOf('<', close + 3);
				continue;
			}
		}
		const end = tagEnd(xml, i + 1);
		if (end < 0) {
			break;
		}
		const next = xml.indexOf('<', end + 1);
		if (first === 63 || first === 33) {
			i = next;
			continue;
		}
		const closing = first === 47;
		let cursor = closing ? i + 2 : i + 1;
		const nameStart = cursor;
		while (cursor < end && isNameCharCode(xml.charCodeAt(cursor))) {
			cursor++;
		}
		if (cursor === nameStart) {
			i = next;
			continue;
		}
		if (closing) {
			if (stack.length > 1) {
				stack.pop();
			}
			i = next;
			continue;
		}
		const tag = xml.slice(nameStart, cursor);
		const selfClosing = xml.charCodeAt(end - 1) === 47;
		const attrEnd = selfClosing ? end - 1 : end;
		const element: OrderedXmlElement = {
			name: localName(tag),
			attrs: cursor < attrEnd ? parseAttributes(xml, cursor, attrEnd) : {},
			children: [],
		};
		stack[stack.length - 1]!.children.push(element);
		if (!selfClosing) {
			stack.push(element);
		}
		i = next;
	}
	return root.children[0];
}

/** First direct child named `name`. */
export function orderedChild(
	element: OrderedXmlElement | undefined,
	name: string,
): OrderedXmlElement | undefined {
	return element?.children.find((child) => child.name === name);
}

/** Depth-first search for the first descendant named `name`. */
export function findOrderedDescendant(
	element: OrderedXmlElement | undefined,
	name: string,
): OrderedXmlElement | undefined {
	if (!element) {
		return undefined;
	}
	for (const child of element.children) {
		if (child.name === name) {
			return child;
		}
		const nested = findOrderedDescendant(child, name);
		if (nested) {
			return nested;
		}
	}
	return undefined;
}
