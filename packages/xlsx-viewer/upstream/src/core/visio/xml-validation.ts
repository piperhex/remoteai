import { fail, type VisioPackageLimits } from './package-common';
import type { VisioMemoryBudget } from './memory-budget';

const xmlName = '[\\p{L}_:][\\p{L}\\p{N}\\p{M}_.:\\-\\u00b7]*';
const tagName = new RegExp(`^(${xmlName})`, 'u');
const attribute = new RegExp(
	`[ \\t\\r\\n]+(${xmlName})[ \\t\\r\\n]*=[ \\t\\r\\n]*(?:"([^"<]*)"|'([^'<]*)')`,
	'uy',
);
function isXmlSpace(c: number): boolean {
	return c === 32 || c === 9 || c === 10 || c === 13;
}
function isAsciiNameStart(c: number): boolean {
	return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 58;
}
function isAsciiNameChar(c: number): boolean {
	return (
		(c >= 65 && c <= 90) ||
		(c >= 97 && c <= 122) ||
		(c >= 48 && c <= 57) ||
		c === 95 ||
		c === 58 ||
		c === 46 ||
		c === 45
	);
}
function scanTagName(body: string): string | undefined {
	const len = body.length;
	if (!len) return undefined;
	const c0 = body.charCodeAt(0);
	if (c0 < 128 && isAsciiNameStart(c0)) {
		let i = 1;
		while (i < len) {
			const c = body.charCodeAt(i);
			if (c < 128) {
				if (isAsciiNameChar(c)) {
					i++;
					continue;
				}
				return body.slice(0, i);
			}
			return tagName.exec(body)?.[1];
		}
		return body;
	}
	return tagName.exec(body)?.[1];
}
function isXmlWhitespaceFrom(value: string, start: number): boolean {
	for (let i = start; i < value.length; i++) {
		if (!isXmlSpace(value.charCodeAt(i))) return false;
	}
	return true;
}
const reservedNamespaces = new Map([
	['xml', 'http://www.w3.org/XML/1998/namespace'],
	['xmlns', 'http://www.w3.org/2000/xmlns/'],
]);
/** Prefix bindings an element declares, chained to its parent's (a Map, so no key reaches a prototype). */
type NamespaceScope = { bindings: Map<string, string>; parent: NamespaceScope | undefined };
function lookupNamespace(scope: NamespaceScope | undefined, prefix: string): string | undefined {
	const reserved = reservedNamespaces.get(prefix);
	if (reserved !== undefined) return reserved;
	for (; scope; scope = scope.parent) {
		const uri = scope.bindings.get(prefix);
		if (uri !== undefined) return uri;
	}
	return undefined;
}
/**
 * Why a part over the node limit is refused, in words a user can act on: the shapes the part
 * holds (counted from their start tags, since the part is never parsed), else its node count.
 */
export function nodeLimitMessage(xml: string, limit: number): string {
	const shapes = xml.match(/<(?:[\w.-]+:)?Shape[\s/>]/g)?.length ?? 0;
	return shapes
		? `The page has ${shapes} shapes, more than this viewer can open (it reads at most ${limit} XML nodes per part).`
		: `A part of this drawing has more than ${limit} XML nodes, more than this viewer can open.`;
}
/**
 * Measured V8 heap, in bytes, the shared XML parser keeps for one node of each kind, and for each
 * character of the part (attribute values and text keep slices of it).
 */
const HEAP = { element: 800, attribute: 240, other: 140, char: 1 } as const;
const INVALID_ENTITY_RE = /&(?!(?:amp|lt|gt|apos|quot|#\d+|#x[\da-fA-F]+);)/;
const CHAR_REF_RE = /&#(x[\da-fA-F]+|\d+);/g;
const DOCTYPE_OR_ENTITY_RE = /<!DOCTYPE|<!ENTITY/i;
const INVALID_XML_CHARS_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;

/**
 * Bound DOM construction first and reject the malformed input that tolerant XML parsers repair.
 * With `heap`, the part's estimated heap, `copies` times over, is added to it, or the scan stops
 * once it would not fit.
 */
export function inspectXml(
	xml: string,
	limits: VisioPackageLimits,
	check: () => void,
	encoding = 'utf-8',
	heap?: Pick<VisioMemoryBudget, 'used' | 'limit' | 'refuse'>,
	copies = 1,
): number {
	if (xml.length > limits.maxXmlChars) fail('LIMIT_XML', 'XML character limit exceeded');
	if (DOCTYPE_OR_ENTITY_RE.test(xml) || INVALID_XML_CHARS_RE.test(xml))
		fail('INVALID_XML', 'DTD, entities, or invalid XML characters');
	const stack: { name: string; namespaces: NamespaceScope | undefined }[] = [];
	const xmlLen = xml.length;
	let nodes = 0,
		roots = 0,
		at = 0,
		iters = 0;
	let used = (heap?.used ?? 0) + xmlLen * HEAP.char * copies;
	if (heap && used > heap.limit) heap.refuse();
	const node = (cost: number) => {
		if (++nodes > limits.maxXmlNodes) fail('LIMIT_XML', nodeLimitMessage(xml, limits.maxXmlNodes));
		if (heap && (used += cost * copies) > heap.limit) heap.refuse();
	};
	const text = (value: string) => {
		if (!value.includes('&')) return;
		if (INVALID_ENTITY_RE.test(value)) fail('INVALID_XML', 'Invalid XML entity reference');
		CHAR_REF_RE.lastIndex = 0;
		for (let match = CHAR_REF_RE.exec(value); match; match = CHAR_REF_RE.exec(value)) {
			const digits = match[1] ?? '',
				code = digits.charCodeAt(0) === 120 ? parseInt(digits.slice(1), 16) : Number(digits);
			if (!(
				code === 9 ||
				code === 10 ||
				code === 13 ||
				(code >= 32 && code <= 0xd7ff) ||
				(code >= 0xe000 && code <= 0xfffd) ||
				(code >= 0x10000 && code <= 0x10ffff)
			))
				fail('INVALID_XML', 'Invalid XML character reference');
		}
	};
	while (at < xmlLen) {
		if ((iters++ & 255) === 0) check();
		if (xml.charCodeAt(at) !== 60) {
			const stop = xml.indexOf('<', at),
				end = stop < 0 ? xmlLen : stop,
				value = xml.slice(at, end);
			if ((!stack.length && !isXmlWhitespaceFrom(value, 0)) || value.includes(']]>'))
				fail('INVALID_XML', 'Text outside XML root or invalid text');
			text(value);
			node(HEAP.other);
			at = end;
			continue;
		}
		const second = xml.charCodeAt(at + 1);
		const markup =
			second === 63 ||
			(second === 33 && (xml.startsWith('<!--', at) || xml.startsWith('<![CDATA[', at)));
		node(markup ? HEAP.other : second === 47 ? 0 : HEAP.element);
		if (markup) {
			const comment = second === 33 && xml.startsWith('<!--', at),
				cdata = second === 33 && !comment;
			const start = at + (comment ? 4 : cdata ? 9 : 2),
				token = comment ? '-->' : cdata ? ']]>' : '?>';
			const end = xml.indexOf(token, start);
			if (end < 0) fail('INVALID_XML', 'Unterminated XML construct');
			const value = xml.slice(start, end);
			if ((comment && (value.includes('--') || value.endsWith('-'))) || (cdata && !stack.length))
				fail('INVALID_XML', 'Invalid XML comment or CDATA');
			if (
				!comment &&
				!cdata &&
				(!tagName.test(value) ||
					(/^xml(?:[ \t\r\n]|$)/i.test(value) && (at !== 0 || !/^xml[ \t\r\n]/.test(value))))
			)
				fail('INVALID_XML', 'Invalid XML processing instruction');
			if (!comment && !cdata && /^xml[ \t\r\n]/.test(value)) inspectDeclaration(value, encoding);
			at = end + token.length;
			continue;
		}
		let end = at + 1,
			quote = 0;
		for (; end < xmlLen; end++) {
			const c = xml.charCodeAt(end);
			if (quote) {
				if (c === quote) quote = 0;
			} else if (c === 34 || c === 39) quote = c;
			else if (c === 62) break;
		}
		if (end === xmlLen) fail('INVALID_XML', 'Unterminated XML tag');
		let bodyStart = at + 1;
		let bodyEnd = end;
		const closing = xml.charCodeAt(bodyStart) === 47;
		if (closing) bodyStart++;
		const empty = bodyEnd > bodyStart && xml.charCodeAt(bodyEnd - 1) === 47;
		if (empty) bodyEnd--;
		const body = xml.slice(bodyStart, bodyEnd);
		const name = scanTagName(body);
		if (!name) fail('INVALID_XML', 'Invalid XML element name');
		let cursor = name.length;
		if (closing) {
			if (empty || !isXmlWhitespaceFrom(body, cursor) || stack.pop()?.name !== name)
				fail('INVALID_XML', 'Mismatched XML closing tag');
		} else {
			const parentNamespaces = stack.length ? stack[stack.length - 1]!.namespaces : undefined;
			let namespaces = parentNamespaces;
			let ownBindings: Map<string, string> | undefined;
			let attr0: string | undefined;
			let attr1: string | undefined;
			let attrs: Set<string> | undefined;
			let hasColon = false;
			const bodyLen = body.length;
			while (!isXmlWhitespaceFrom(body, cursor)) {
				let attrName: string;
				let value: string;
				// ASCII fast-path for standard XML attributes; falls back to Unicode regex on non-ASCII names.
				let p = cursor;
				let asciiMatched = false;
				if (p < bodyLen && isXmlSpace(body.charCodeAt(p))) {
					while (p < bodyLen && isXmlSpace(body.charCodeAt(p))) p++;
					const nameStart = p;
					const c0 = p < bodyLen ? body.charCodeAt(p) : 0;
					if (c0 < 128 && isAsciiNameStart(c0)) {
						p++;
						let nonAscii = false;
						while (p < bodyLen) {
							const c = body.charCodeAt(p);
							if (c >= 128) {
								nonAscii = true;
								break;
							}
							if (isAsciiNameChar(c)) p++;
							else break;
						}
						if (!nonAscii) {
							const nameEnd = p;
							while (p < bodyLen && isXmlSpace(body.charCodeAt(p))) p++;
							if (p < bodyLen && body.charCodeAt(p) === 61) {
								p++;
								while (p < bodyLen && isXmlSpace(body.charCodeAt(p))) p++;
								const q = p < bodyLen ? body.charCodeAt(p) : 0;
								if (q === 34 || q === 39) {
									const valStart = ++p;
									while (p < bodyLen) {
										const vc = body.charCodeAt(p);
										if (vc === q) break;
										if (vc === 60) {
											p = bodyLen;
											break;
										}
										p++;
									}
									if (p < bodyLen) {
										attrName = body.slice(nameStart, nameEnd);
										value = body.slice(valStart, p);
										cursor = p + 1;
										asciiMatched = true;
									}
								}
							}
						}
					}
				}
				if (!asciiMatched) {
					attribute.lastIndex = cursor;
					const match = attribute.exec(body);
					if (!match) fail('INVALID_XML', 'Malformed or duplicate XML attribute');
					attrName = match[1] ?? '';
					value = match[2] ?? match[3] ?? '';
					cursor = attribute.lastIndex;
				}
				const name = attrName!;
				const val = value!;
				if (attrs) {
					if (attrs.has(name)) fail('INVALID_XML', 'Malformed or duplicate XML attribute');
					attrs.add(name);
				} else if (attr0 === undefined) {
					attr0 = name;
				} else if (attr1 === undefined) {
					if (name === attr0) fail('INVALID_XML', 'Malformed or duplicate XML attribute');
					attr1 = name;
				} else {
					if (name === attr0 || name === attr1)
						fail('INVALID_XML', 'Malformed or duplicate XML attribute');
					attrs = new Set([attr0, attr1, name]);
				}
				text(val);
				if (name.includes(':')) {
					hasColon = true;
					if (name.startsWith('xmlns:')) {
						const uri = decodeXmlAttribute(val);
						reservedBinding(name, uri);
						if (!ownBindings) {
							ownBindings = new Map();
							namespaces = { bindings: ownBindings, parent: parentNamespaces };
						}
						ownBindings.set(name.slice(6), uri);
					}
				} else if (name === 'xmlns') reservedBinding(name, decodeXmlAttribute(val));
				node(HEAP.attribute);
			}
			if (hasColon) {
				const expanded = new Set<string>();
				const checkExpanded = (attr: string) => {
					const colon = attr.indexOf(':');
					const uri = colon < 0 ? '' : lookupNamespace(namespaces, attr.slice(0, colon));
					if (uri === undefined) fail('INVALID_XML', 'Unbound XML attribute prefix');
					const key = `${uri}\u0000${attr.slice(colon + 1)}`;
					if (expanded.has(key)) fail('INVALID_XML', 'Duplicate expanded XML attribute name');
					expanded.add(key);
				};
				if (attrs) {
					for (const attr of attrs) checkExpanded(attr);
				} else {
					if (attr0 !== undefined) checkExpanded(attr0);
					if (attr1 !== undefined) checkExpanded(attr1);
				}
			}
			if (!stack.length && ++roots > 1) fail('INVALID_XML', 'Multiple XML roots');
			if (stack.length + 1 > limits.maxXmlDepth) fail('LIMIT_XML', 'XML depth limit exceeded');
			if (!empty) stack.push({ name, namespaces });
		}
		at = end + 1;
	}
	check();
	if (stack.length || roots !== 1) fail('INVALID_XML', 'Missing or unclosed XML root');
	if (heap) heap.used = used;
	return nodes;
}

function inspectDeclaration(value: string, encoding: string): void {
	const declarations: [string, string][] = [];
	let cursor = 3;
	while (!isXmlWhitespaceFrom(value, cursor)) {
		attribute.lastIndex = cursor;
		const match = attribute.exec(value);
		if (!match) fail('INVALID_XML', 'Malformed XML declaration');
		declarations.push([match[1] ?? '', match[2] ?? match[3] ?? '']);
		cursor = attribute.lastIndex;
	}
	if (declarations.shift()?.join('=') !== 'version=1.0')
		fail('INVALID_XML', 'Only XML version 1.0 is supported');
	if (declarations[0]?.[0] === 'encoding') {
		const declared = (declarations.shift()?.[1] ?? '').toLowerCase().replace(/-/g, '');
		const actual = encoding.replace(/-/g, '');
		if (declared !== actual && !(declared === 'utf16' && actual.startsWith('utf16')))
			fail('INVALID_XML', 'Unsupported or mismatched XML encoding declaration');
	}
	if (declarations[0]?.[0] === 'standalone') {
		const standalone = declarations.shift()?.[1];
		if (standalone !== 'yes' && standalone !== 'no')
			fail('INVALID_XML', 'Invalid standalone XML declaration');
	}
	if (declarations.length) fail('INVALID_XML', 'Invalid XML declaration attributes');
}

function decodeXmlAttribute(value: string): string {
	const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' };
	return value
		.replace(/[\t\r\n]/g, ' ')
		.replace(/&(amp|lt|gt|apos|quot|#x[\da-fA-F]+|#\d+);/g, (_, entity: string) => {
			if (entity.startsWith('#x')) return String.fromCodePoint(parseInt(entity.slice(2), 16));
			if (entity.startsWith('#')) return String.fromCodePoint(Number(entity.slice(1)));
			return entities[entity] ?? '';
		});
}

/**
 * Namespaces in XML 1.0 section 3: `xmlns` and `xml` are bound only to their own names, nothing
 * else is bound to those names, and a prefix is never bound to the empty name.
 */
function reservedBinding(name: string, uri: string): void {
	const xml = reservedNamespaces.get('xml'),
		xmlns = reservedNamespaces.get('xmlns');
	if (
		name === 'xmlns:xmlns' ||
		uri === xmlns ||
		(name === 'xmlns:xml' ? uri !== xml : uri === xml) ||
		(name !== 'xmlns' && !uri)
	)
		fail('INVALID_XML', 'Invalid reserved XML namespace binding');
}
