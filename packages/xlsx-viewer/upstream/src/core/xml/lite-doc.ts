// Full-document single-pass fast XML parser producing DOM-compatible read-only `LiteDocument` /
// `LiteElement` trees with namespace scope tracking, inline `XmlParseLimits` and DTD/ENTITY
// enforcement, optional source spans, and transparent `parseReadOnlyXml` fallback to `parseXml`.
import { LiteDeclinedError, LiteDocument, LiteElement, XMLNS_NS, XML_NS } from './lite-node';
import { normalizeXmlLineEndings } from './line-endings';
import {
	DEFAULT_XML_LIMITS,
	XmlLimitError,
	parseXml,
	withoutByteOrderMark,
	type ParseOptions,
	type XmlDocument,
	type XmlParseLimits,
} from './xml';

/** Options for {@link parseLiteDocument}. */
export interface LiteDocumentOptions {
	/** Format name used in error messages; defaults to `OOXML`. */
	label?: string;
	/** Resource limits enforced inline during the single pass. */
	limits?: XmlParseLimits;
	/** Record `sourceStart`, `sourceEnd`, `innerStart`, and `innerEnd` offsets on elements. */
	recordSpans?: boolean;
}

/** Options for {@link parseReadOnlyXml}. */
export interface ReadOnlyXmlOptions extends ParseOptions {
	/** Record source character spans on parsed `LiteElement` nodes. */
	recordSpans?: boolean;
}

const ENTITIES: ReadonlyMap<string, string> = new Map([
	['amp', '&'],
	['lt', '<'],
	['gt', '>'],
	['quot', '"'],
	['apos', "'"],
]);
const REFERENCE = /&(?:(?:#x([0-9A-Fa-f]+)|#([0-9]+)|([A-Za-z]+));)?/g;
const ATTR_SPACE = /[\t\n\r]/;
const ATTR_SPACE_G = /[\t\n\r]/g;
const DECLARATIONS = /<!DOCTYPE|<!ENTITY/i;
const EMPTY_NS: ReadonlyMap<string, string> = new Map();

export const isXmlSpace = (code: number): boolean =>
	code === 32 || code === 9 || code === 10 || code === 13;

/** Decodes XML entity and numeric character references; returns `undefined` if malformed. */
export function decodeXmlEntities(text: string): string | undefined {
	if (!text.includes('&')) return text;
	let ok = true;
	const out = text.replace(
		REFERENCE,
		(all, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
			if (name !== undefined) {
				const value = ENTITIES.get(name);
				if (value === undefined) ok = false;
				return value ?? all;
			}
			if (hex !== undefined || dec !== undefined) {
				const code = hex !== undefined ? Number.parseInt(hex, 16) : Number(dec);
				if (
					!(code > 0 && code <= 0x10ffff) ||
					(code >= 0xd800 && code <= 0xdfff) ||
					(code < 0x20 && code !== 0x9 && code !== 0xa && code !== 0xd)
				) {
					ok = false;
					return all;
				}
				return String.fromCodePoint(code);
			}
			ok = false;
			return all;
		},
	);
	return ok ? out : undefined;
}

export function matchesCloseTag(
	source: string,
	start: number,
	gt: number,
	tagName: string,
): boolean {
	let end = gt;
	while (end > start && isXmlSpace(source.charCodeAt(end - 1))) end--;
	const len = end - start;
	if (len !== tagName.length) return false;
	for (let i = 0; i < len; i++) {
		if (source.charCodeAt(start + i) !== tagName.charCodeAt(i)) return false;
	}
	return true;
}

function utf8ByteLength(text: string): number {
	let bytes = 0;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code < 0x80) bytes += 1;
		else if (code < 0x800) bytes += 2;
		else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
			bytes += 4;
			i++;
		} else bytes += 3;
	}
	return bytes;
}

function throwDtdError(label: string): never {
	throw new Error(`${label} XML with DTD or entity declarations is not supported`);
}

function isWhitespaceOnly(source: string, start: number, end: number): boolean {
	for (let i = start; i < end; i++) {
		if (!isXmlSpace(source.charCodeAt(i))) return false;
	}
	return true;
}

function handleBang(source: string, lt: number, top: LiteElement | null, label: string): number {
	if (source.startsWith('<!--', lt)) {
		const end = source.indexOf('-->', lt + 4);
		if (end < 0) throw new LiteDeclinedError();
		const body = source.slice(lt + 4, end);
		if (DECLARATIONS.test(body)) throwDtdError(label);
		if (body.includes('--') || body.endsWith('-')) throw new LiteDeclinedError();
		return end + 3;
	}
	if (source.startsWith('<![CDATA[', lt)) {
		if (!top) throw new LiteDeclinedError();
		const end = source.indexOf(']]>', lt + 9);
		if (end < 0) throw new LiteDeclinedError();
		const text = source.slice(lt + 9, end);
		if (DECLARATIONS.test(text)) throwDtdError(label);
		top.childNodes.push(text);
		return end + 3;
	}
	const head = source.slice(lt, lt + 9);
	if (DECLARATIONS.test(head)) throwDtdError(label);
	throw new LiteDeclinedError();
}

function resolveNamespaces(
	parentNs: ReadonlyMap<string, string>,
	attrs: string[],
): ReadonlyMap<string, string> {
	const next = new Map(parentNs);
	for (let i = 0; i < attrs.length; i += 2) {
		const name = attrs[i]!;
		const value = attrs[i + 1]!;
		if (name === 'xmlns') {
			if (value === XML_NS || value === XMLNS_NS) throw new LiteDeclinedError();
			if (value) next.set('', value);
			else next.delete('');
		} else if (name.startsWith('xmlns:')) {
			const prefix = name.slice(6);
			if (!prefix || prefix === 'xmlns') throw new LiteDeclinedError();
			if (prefix === 'xml') {
				if (value !== XML_NS) throw new LiteDeclinedError();
				continue;
			}
			if (!value || value === XML_NS || value === XMLNS_NS) throw new LiteDeclinedError();
			next.set(prefix, value);
		}
	}
	return next;
}

function validatePrefixedAttrs(
	attrs: string[],
	nsMap: ReadonlyMap<string, string>,
	prefixedCount: number,
): void {
	let seenExpanded: Set<string> | undefined;
	for (let i = 0; i < attrs.length; i += 2) {
		const name = attrs[i]!;
		const colon = name.indexOf(':');
		if (colon < 0) continue;
		const prefix = name.slice(0, colon);
		const local = name.slice(colon + 1);
		if (!prefix || !local || local.includes(':')) throw new LiteDeclinedError();
		if (prefix === 'xmlns') continue;
		const uri = prefix === 'xml' ? XML_NS : nsMap.get(prefix);
		if (!uri) throw new LiteDeclinedError();
		if (prefixedCount >= 2) {
			seenExpanded ??= new Set();
			const key = `${uri}\0${local}`;
			if (seenExpanded.has(key)) throw new LiteDeclinedError();
			seenExpanded.add(key);
		}
	}
}

/**
 * Single-pass fast parser for a complete XML document. Enforces `XmlParseLimits` and rejects
 * `<!DOCTYPE` / `<!ENTITY` declarations inline, tracks namespace scopes without copying maps on
 * elements that declare no namespaces, and optionally records source character spans.
 * Throws {@link LiteDeclinedError} on exotic or malformed constructs so {@link parseReadOnlyXml}
 * can delegate to `parseXml`.
 */
export function parseLiteDocument(input: string, options: LiteDocumentOptions = {}): LiteDocument {
	const label = options.label ?? 'OOXML';
	const limits = options.limits;
	const maxDepth = limits?.maxDepth ?? DEFAULT_XML_LIMITS.maxDepth;
	const maxNodes = limits?.maxNodes ?? DEFAULT_XML_LIMITS.maxNodes;
	const maxInputBytes = limits?.maxInputBytes;
	const maxAttributeBytes = limits?.maxAttributeBytes;
	const recordSpans = options.recordSpans === true;

	const stripped = withoutByteOrderMark(input);
	// A second BOM is invalid XML; decline so parseXml produces the canonical error.
	if (stripped.charCodeAt(0) === 0xfeff) throw new LiteDeclinedError();
	if (
		maxInputBytes !== undefined &&
		(stripped.length > maxInputBytes ||
			(stripped.length * 3 > maxInputBytes && utf8ByteLength(stripped) > maxInputBytes))
	) {
		throw new XmlLimitError(
			`${label} XML exceeds the input size limit of ${maxInputBytes} bytes`,
			'maxInputBytes',
			maxInputBytes,
		);
	}

	const source = normalizeXmlLineEndings(stripped);
	const n = source.length;
	let pos = 0;

	// Optional leading XML declaration (must appear at position 0 with no preceding whitespace).
	if (source.startsWith('<?xml', 0)) {
		const afterXml = source.charCodeAt(5);
		if (!isXmlSpace(afterXml)) throw new LiteDeclinedError();
		const endDecl = source.indexOf('?>', 5);
		if (endDecl < 0) throw new LiteDeclinedError();
		const declBody = source.slice(5, endDecl);
		if (DECLARATIONS.test(declBody)) throwDtdError(label);
		if (declBody.includes('<') || !/\bversion\s*=\s*(?:"1\.[01]"|'1\.[01]')/.test(declBody))
			throw new LiteDeclinedError();
		pos = endDecl + 2;
	}

	const stack: LiteElement[] = [];
	const nsStack: ReadonlyMap<string, string>[] = [EMPTY_NS];
	let top: LiteElement | null = null;
	let root: LiteElement | null = null;
	let nodes = 0;

	while (pos < n) {
		const lt = source.indexOf('<', pos);
		const end = lt < 0 ? n : lt;
		if (end > pos) {
			if (!top) {
				if (!isWhitespaceOnly(source, pos, end)) throw new LiteDeclinedError();
			} else {
				const rawText = source.slice(pos, end);
				if (rawText.includes(']]>')) throw new LiteDeclinedError();
				const text = decodeXmlEntities(rawText);
				if (text === undefined) throw new LiteDeclinedError();
				top.childNodes.push(text);
			}
		}
		if (lt < 0) break;

		const next = source.charCodeAt(lt + 1);
		if (next === 33) {
			pos = handleBang(source, lt, top, label);
			continue;
		}
		if (next === 63) {
			// Processing instructions (other than the leading <?xml?> handled above) decline to parseXml.
			const endPi = source.indexOf('?>', lt + 2);
			if (endPi >= 0 && DECLARATIONS.test(source.slice(lt, endPi + 2))) throwDtdError(label);
			throw new LiteDeclinedError();
		}
		if (next === 47) {
			const gt = source.indexOf('>', lt + 2);
			if (gt < 0 || !top || !matchesCloseTag(source, lt + 2, gt, top.tagName))
				throw new LiteDeclinedError();
			if (recordSpans) {
				top.innerEnd = lt;
				top.sourceEnd = gt + 1;
			}
			stack.pop();
			nsStack.pop();
			top = stack.length > 0 ? stack[stack.length - 1]! : null;
			pos = gt + 1;
			continue;
		}

		// Start tag.
		if (!top && root !== null) throw new LiteDeclinedError();
		let i = lt + 1;
		let colon = -1;
		while (i < n) {
			const code = source.charCodeAt(i);
			if (isXmlSpace(code) || code === 62 || code === 47) break;
			if (code === 58) {
				if (colon >= 0) throw new LiteDeclinedError();
				colon = i;
			} else if (code === 60 || code === 33 || code === 63 || code === 34 || code === 39) {
				throw new LiteDeclinedError();
			}
			i++;
		}
		if (i === lt + 1 || colon === lt + 1 || colon === i - 1) throw new LiteDeclinedError();
		const tagName = source.slice(lt + 1, i);
		const prefix = colon < 0 ? '' : source.slice(lt + 1, colon);
		const localName = colon < 0 ? tagName : source.slice(colon + 1, i);

		nodes++;
		if (nodes > maxNodes) {
			throw new XmlLimitError(
				`${label} XML exceeds the limit of ${maxNodes} elements`,
				'maxNodes',
				maxNodes,
			);
		}

		const attrs: string[] = [];
		let hasNsDecl = false;
		let prefixedAttrCount = 0;
		let attrBytes = 0;
		let selfClosing = false;
		let afterTag = -1;

		for (;;) {
			while (i < n && isXmlSpace(source.charCodeAt(i))) i++;
			if (i >= n) throw new LiteDeclinedError();
			const code = source.charCodeAt(i);
			if (code === 62) {
				afterTag = i + 1;
				break;
			}
			if (code === 47) {
				if (source.charCodeAt(i + 1) !== 62) throw new LiteDeclinedError();
				selfClosing = true;
				afterTag = i + 2;
				break;
			}
			const nameStart = i;
			let attrColon = -1;
			while (i < n) {
				const ac = source.charCodeAt(i);
				if (ac === 61 || isXmlSpace(ac)) break;
				if (ac === 60 || ac === 62 || ac === 47 || ac === 34 || ac === 39)
					throw new LiteDeclinedError();
				if (ac === 58 && attrColon < 0) attrColon = i;
				i++;
			}
			const nameEnd = i;
			if (nameEnd === nameStart) throw new LiteDeclinedError();
			while (i < n && isXmlSpace(source.charCodeAt(i))) i++;
			if (source.charCodeAt(i) !== 61) throw new LiteDeclinedError();
			let q = i + 1;
			while (q < n && isXmlSpace(source.charCodeAt(q))) q++;
			const quoteCode = source.charCodeAt(q);
			if (quoteCode !== 34 && quoteCode !== 39) throw new LiteDeclinedError();
			const close = source.indexOf(quoteCode === 34 ? '"' : "'", q + 1);
			if (close < 0) throw new LiteDeclinedError();
			const rawValLen = close - (q + 1);
			if (maxAttributeBytes !== undefined) {
				attrBytes += rawValLen;
				if (attrBytes > maxAttributeBytes) {
					throw new XmlLimitError(
						`${label} XML exceeds the attribute size limit of ${maxAttributeBytes} bytes`,
						'maxAttributeBytes',
						maxAttributeBytes,
					);
				}
			}
			const name = source.slice(nameStart, nameEnd);
			const raw = source.slice(q + 1, close);
			if (raw.includes('<')) {
				if (DECLARATIONS.test(raw)) throwDtdError(label);
				throw new LiteDeclinedError();
			}
			for (let k = 0; k < attrs.length; k += 2) {
				if (attrs[k] === name) throw new LiteDeclinedError();
			}
			const normalized = ATTR_SPACE.test(raw) ? raw.replace(ATTR_SPACE_G, ' ') : raw;
			const value = decodeXmlEntities(normalized);
			if (value === undefined) throw new LiteDeclinedError();
			if (name.charCodeAt(0) === 120 && (name === 'xmlns' || name.startsWith('xmlns:'))) {
				hasNsDecl = true;
			} else if (attrColon >= 0) {
				prefixedAttrCount++;
			}
			attrs.push(name, value);
			i = close + 1;
			const after = source.charCodeAt(i);
			if (i < n && !isXmlSpace(after) && after !== 62 && after !== 47)
				throw new LiteDeclinedError();
		}

		if (!selfClosing && stack.length + 1 > maxDepth) {
			throw new XmlLimitError(
				`${label} XML exceeds the nesting depth limit of ${maxDepth}`,
				'maxDepth',
				maxDepth,
			);
		}

		const parentNs = nsStack[nsStack.length - 1]!;
		const nsMap = hasNsDecl ? resolveNamespaces(parentNs, attrs) : parentNs;
		const elementNs = prefix ? nsMap.get(prefix) : nsMap.get('');
		if (prefix && !elementNs) throw new LiteDeclinedError();
		if (prefixedAttrCount > 0) validatePrefixedAttrs(attrs, nsMap, prefixedAttrCount);

		const element = new LiteElement(tagName, localName, elementNs || null, prefix || null, attrs);
		element._ns = nsMap;
		element.parentNode = top;
		if (recordSpans) {
			element._source = source;
			element.sourceStart = lt;
			if (selfClosing) {
				element.innerStart = afterTag;
				element.innerEnd = afterTag;
				element.sourceEnd = afterTag;
			} else {
				element.innerStart = afterTag;
			}
		}

		if (top) {
			element._siblingIndex = top.childNodes.length;
			top.childNodes.push(element);
		} else root = element;

		if (!selfClosing) {
			stack.push(element);
			nsStack.push(nsMap);
			top = element;
		}
		pos = afterTag;
	}

	if (stack.length !== 0 || !root) throw new LiteDeclinedError();
	return new LiteDocument(root, source);
}

function isLimitsOnly(options: ReadOnlyXmlOptions | XmlParseLimits): options is XmlParseLimits {
	return (
		'maxDepth' in options ||
		'maxNodes' in options ||
		'maxInputBytes' in options ||
		'maxAttributeBytes' in options
	);
}

/**
 * Parses an XML document for read-only traversal using {@link parseLiteDocument}, transparently
 * falling back to {@link parseXml} when {@link LiteDeclinedError} is thrown on exotic constructs.
 * Security errors (DTD/ENTITY declarations, {@link XmlLimitError}) are never swallowed.
 */
export function parseReadOnlyXml(
	source: string,
	options?: ReadOnlyXmlOptions | XmlParseLimits,
): XmlDocument {
	const resolved: ReadOnlyXmlOptions = options
		? isLimitsOnly(options)
			? { limits: options }
			: options
		: {};
	if (resolved.warningsAsErrors || resolved.onWarning) return parseXml(source, resolved);
	try {
		return parseLiteDocument(source, resolved).asDocument();
	} catch (error) {
		if (error instanceof LiteDeclinedError) return parseXml(source, resolved);
		throw error;
	}
}
