import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { installXmldomGrammarCache } from './xmldom-grammar-cache';
import {
	LiteDocument,
	LiteElement,
	serializeLiteDocument,
	serializeLiteElement,
	stripNonXml,
} from './lite-node';
import { NS } from './namespaces';
import { normalizeXmlLineEndings } from './line-endings';

export type XmlDocument = Document;
export type XmlElement = Element;
export type XmlNode = Node;
type XmldomNode = Parameters<InstanceType<typeof XMLSerializer>['serializeToString']>[0];

export interface XmlParseLimits {
	/** Maximum element nesting depth; defaults to {@link DEFAULT_XML_LIMITS}. */
	maxDepth?: number;
	/** Maximum number of element start tags in one part; defaults to {@link DEFAULT_XML_LIMITS}. */
	maxNodes?: number;
	/** Maximum input size in bytes (when set). */
	maxInputBytes?: number;
	/** Maximum total attribute bytes on a single element (when set). */
	maxAttributeBytes?: number;
}

export interface ParseOptions {
	/** Names the document kind in error messages (`Invalid DOCX XML: ...`); defaults to `OOXML`. */
	label?: string;
	/** Resource limits checked by a linear pre-scan before the DOM is built. */
	limits?: XmlParseLimits;
	/** Reject recoverable parser warnings as well as errors (for user-supplied XML formulas). */
	warningsAsErrors?: boolean;
	/** Observe recoverable warnings from the DOM parser. */
	onWarning?: (message: string) => void;
}

/** Defaults far above any real OOXML part, low enough to stop stack and memory exhaustion. */
export const DEFAULT_XML_LIMITS: Readonly<{
	maxDepth: number;
	maxNodes: number;
	maxInputBytes: number;
	maxAttributeBytes: number;
}> = {
	maxDepth: 512,
	maxNodes: 5_000_000,
	maxInputBytes: 256 * 1024 * 1024,
	maxAttributeBytes: 64 * 1024 * 1024,
};

/** Thrown when an XML part breaks one of its {@link XmlParseLimits}. */
export class XmlLimitError extends Error {
	readonly code = 'xml-limit';
	/** The limit that was exceeded. */
	readonly limit: keyof XmlParseLimits;
	/** Its value: the largest depth or element count allowed. */
	readonly maximum: number;
	constructor(message: string, limit: keyof XmlParseLimits, maximum: number) {
		super(message);
		this.name = 'XmlLimitError';
		this.limit = limit;
		this.maximum = maximum;
	}
}

const isTagSpace = (code: number): boolean =>
	code === 32 || code === 9 || code === 10 || code === 13;

/**
 * Linear pre-scan of the markup: throws an {@link XmlLimitError} when nesting depth or the
 * element count exceeds `limits`.
 * It does not check well-formedness; the DOM parser still does that afterwards.
 */
export function checkXmlLimits(xml: string, label: string, limits: XmlParseLimits = {}): void {
	const maxDepth = limits.maxDepth ?? DEFAULT_XML_LIMITS.maxDepth;
	const maxNodes = limits.maxNodes ?? DEFAULT_XML_LIMITS.maxNodes;
	const maxInputBytes = limits.maxInputBytes;
	const maxAttributeBytes = limits.maxAttributeBytes;
	const len = xml.length;
	if (maxInputBytes !== undefined && len > maxInputBytes)
		throw new XmlLimitError(
			`${label} XML exceeds the input size limit of ${maxInputBytes} bytes`,
			'maxInputBytes',
			maxInputBytes,
		);
	let depth = 0;
	let nodes = 0;
	let at = xml.indexOf('<');
	while (at !== -1) {
		const next = xml.charCodeAt(at + 1);
		// Comments (<!--), CDATA (<![CDATA[) and processing instructions (<?) are skipped whole.
		if (next === 33) {
			if (xml.startsWith('<!--', at)) {
				const end = xml.indexOf('-->', at + 4);
				if (end === -1) return;
				at = xml.indexOf('<', end + 3);
				continue;
			}
			if (xml.startsWith('<![CDATA[', at)) {
				const end = xml.indexOf(']]>', at + 9);
				if (end === -1) return;
				at = xml.indexOf('<', end + 3);
				continue;
			}
			at = xml.indexOf('<', at + 1);
			continue;
		}
		if (next === 63) {
			const end = xml.indexOf('?>', at + 2);
			if (end === -1) return;
			at = xml.indexOf('<', end + 2);
			continue;
		}
		const closing = next === 47;
		let i = closing ? at + 2 : at + 1;
		// Tag name: at least one char that is not whitespace, '/', '>' or '<'.
		const nameStart = i;
		while (i < len) {
			const c = xml.charCodeAt(i);
			if (isTagSpace(c) || c === 47 || c === 62 || c === 60) break;
			i++;
		}
		if (i === nameStart || i >= len) {
			at = xml.indexOf('<', at + 1);
			continue;
		}
		let valid = true;
		let selfClosing = false;
		let attrBytes = 0;
		// Scan attributes (or trailing whitespace) up to '>' or '/>'.
		// Names and values never contain '<', so an unterminated tag stops at the next '<'.
		for (;;) {
			while (i < len && isTagSpace(xml.charCodeAt(i))) i++;
			if (i >= len) {
				valid = false;
				break;
			}
			const c = xml.charCodeAt(i);
			if (c === 62) {
				i++;
				break;
			}
			if (c === 47) {
				if (xml.charCodeAt(i + 1) === 62) {
					selfClosing = true;
					i += 2;
					break;
				}
				valid = false;
				break;
			}
			if (c === 60 || closing) {
				valid = false;
				break;
			}
			// Attribute name up to '=' or whitespace
			const attrStart = i;
			while (i < len) {
				const ac = xml.charCodeAt(i);
				if (isTagSpace(ac) || ac === 61 || ac === 47 || ac === 62 || ac === 60) break;
				i++;
			}
			if (i === attrStart) {
				valid = false;
				break;
			}
			while (i < len && isTagSpace(xml.charCodeAt(i))) i++;
			if (xml.charCodeAt(i) !== 61) {
				valid = false;
				break;
			}
			i++;
			while (i < len && isTagSpace(xml.charCodeAt(i))) i++;
			const quote = xml.charCodeAt(i);
			if (quote !== 34 && quote !== 39) {
				valid = false;
				break;
			}
			i++;
			const valStart = i;
			while (i < len) {
				const vc = xml.charCodeAt(i);
				if (vc === quote) {
					if (maxAttributeBytes !== undefined) {
						attrBytes += i - valStart;
						if (attrBytes > maxAttributeBytes)
							throw new XmlLimitError(
								`${label} XML exceeds the attribute size limit of ${maxAttributeBytes} bytes`,
								'maxAttributeBytes',
								maxAttributeBytes,
							);
					}
					i++;
					break;
				}
				if (vc === 60) {
					valid = false;
					break;
				}
				i++;
			}
			if (!valid || i >= len) {
				valid = false;
				break;
			}
		}
		if (!valid) {
			at = xml.indexOf('<', at + 1);
			continue;
		}
		at = xml.indexOf('<', i);
		if (closing) {
			depth--;
			continue;
		}
		nodes++;
		if (nodes > maxNodes)
			throw new XmlLimitError(
				`${label} XML exceeds the limit of ${maxNodes} elements`,
				'maxNodes',
				maxNodes,
			);
		if (!selfClosing && ++depth > maxDepth)
			throw new XmlLimitError(
				`${label} XML exceeds the nesting depth limit of ${maxDepth}`,
				'maxDepth',
				maxDepth,
			);
	}
}

// Parsing turns the CRLF that Office writes after a part's XML declaration into LF (XML
// end-of-line handling); a document parsed from such a part is written back with its CRLF.
const CRLF_DECLARATION = /^<\?xml[^>]*\?>\r\n/;
const crlfDeclarations = new WeakSet<XmlNode>();
const xmlSerializer = new XMLSerializer();
installXmldomGrammarCache();

/** `text` without the byte order mark that may open a decoded document; it is not markup. */
export const withoutByteOrderMark = (text: string): string =>
	text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

/**
 * Parses an XML part into a DOM document. A leading byte order mark is ignored. Parse errors throw
 * (warnings do not), a missing root throws, and DTD or entity declarations are rejected outright
 * (no external or expanded entities).
 */
export function parseXml(source: string, options: ParseOptions = {}): XmlDocument {
	const xml = withoutByteOrderMark(source);
	const label = options.label ?? 'OOXML';
	if (/<!DOCTYPE|<!ENTITY/i.test(xml))
		throw new Error(`${label} XML with DTD or entity declarations is not supported`);
	checkXmlLimits(xml, label, options.limits);
	let parseError = '';
	let parsed: XmlDocument;
	try {
		parsed = new DOMParser({
			locator: false,
			normalizeLineEndings: normalizeXmlLineEndings,
			onError: (level, message) => {
				if (level === 'warning') options.onWarning?.(message);
				if (level !== 'warning' || options.warningsAsErrors) parseError = message;
			},
		}).parseFromString(xml, 'application/xml') as unknown as XmlDocument;
	} catch (error) {
		throw new Error(
			`Invalid ${label} XML: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error },
		);
	}
	if (parseError || !parsed.documentElement)
		throw new Error(`Invalid ${label} XML: ${parseError || 'missing root element'}`);
	if (CRLF_DECLARATION.test(xml)) crlfDeclarations.add(parsed);
	return parsed;
}

export const buildXml = (node: XmlNode): string => {
	if (node instanceof LiteElement) return serializeLiteElement(node);
	if (node instanceof LiteDocument) return serializeLiteDocument(node);
	// xmldom writes text and attribute values as given; a character XML cannot carry would make
	// the part unreadable, so it is dropped here (writers that can encode it do so before).
	const xml = stripNonXml(xmlSerializer.serializeToString(node as unknown as XmldomNode));
	return crlfDeclarations.has(node) ? xml.replace(/^(<\?xml[^>]*\?>)\n/, '$1\r\n') : xml;
};

export const isElement = (node: Node): node is XmlElement => node.nodeType === 1;
export function elements(parent: ParentNode): XmlElement[] {
	const result: XmlElement[] = [];
	const nodes = parent.childNodes;
	for (let index = 0; index < nodes.length; index++) {
		const node = nodes[index];
		if (node && isElement(node)) result.push(node);
	}
	return result;
}
export const textContent = (element: XmlElement): string => element.textContent ?? '';
export const makeNS = (doc: XmlDocument, ns: string, qualified: string): XmlElement =>
	doc.createElementNS(ns, qualified);

/**
 * Whether `element` has local name `local` in namespace `ns`. With `lenient`, an element with no
 * namespace also matches (hand-written test XML and some tools omit declarations).
 */
export function named(
	element: XmlElement | null | undefined,
	local: string,
	ns: string,
	lenient = true,
): boolean {
	if (!element || element.localName !== local) return false;
	return element.namespaceURI === ns || (lenient && !element.namespaceURI);
}

/** Direct child elements named `local` in `ns`. */
export function children(
	parent: ParentNode,
	local: string,
	ns: string,
	lenient = true,
): XmlElement[] {
	const result: XmlElement[] = [];
	const nodes = parent.childNodes;
	for (let index = 0; index < nodes.length; index++) {
		const node = nodes[index];
		if (node && node.nodeType === 1 && named(node as XmlElement, local, ns, lenient))
			result.push(node as XmlElement);
	}
	return result;
}

/** The first direct child element named `local` in `ns`. */
export function first(
	parent: ParentNode | null | undefined,
	local: string,
	ns: string,
	lenient = true,
): XmlElement | undefined {
	if (!parent) return undefined;
	const nodes = parent.childNodes;
	for (let index = 0; index < nodes.length; index++) {
		const node = nodes[index];
		if (node && isElement(node) && named(node, local, ns, lenient)) return node;
	}
	return undefined;
}

/** An attribute by namespace and local name, falling back to the `prefix:local` form. */
export function attr(
	element: XmlElement | null | undefined,
	local: string,
	ns: string,
	prefix: string,
): string | undefined {
	return (
		element?.getAttributeNS(ns, local) ?? element?.getAttribute(`${prefix}:${local}`) ?? undefined
	);
}

/** `r:id`-style relationship attribute (`id`, `embed`, `link`...) on an element. */
export const relAttr = (element: XmlElement | null | undefined, local: string) =>
	attr(element, local, NS.r, 'r');

/**
 * Descendant elements of `root` (not `root` itself) in document order, like
 * `getElementsByTagNameNS(ns, local)` but one iterative walk without the live list, which the
 * DOM library re-walks and allocates a frame per node for. `visit` returns nothing; the matches
 * are handed over one by one so callers need no intermediate array.
 */
export function forEachDescendantNS(
	root: ParentNode,
	matches: (element: XmlElement) => boolean,
	visit: (element: XmlElement) => void,
): void {
	if (root instanceof LiteElement || root instanceof LiteDocument) {
		const stack: LiteElement[] = [];
		if (root instanceof LiteDocument) {
			stack.push(root.documentElement);
		} else {
			const children = root.childNodes;
			for (let i = children.length - 1; i >= 0; i--) {
				const child = children[i];
				if (child && typeof child !== 'string') stack.push(child);
			}
		}
		while (stack.length > 0) {
			const el = stack.pop()!;
			const xmlEl = el.asElement();
			if (matches(xmlEl)) visit(xmlEl);
			const children = el.childNodes;
			for (let i = children.length - 1; i >= 0; i--) {
				const child = children[i];
				if (child && typeof child !== 'string') stack.push(child);
			}
		}
		return;
	}
	let node: Node | null = root.firstChild;
	while (node) {
		if (node.nodeType === 1 && matches(node as XmlElement)) visit(node as XmlElement);
		if (node.firstChild) node = node.firstChild;
		else {
			while (node && node !== (root as Node) && !node.nextSibling) node = node.parentNode;
			node = node && node !== (root as Node) ? node.nextSibling : null;
		}
	}
}
