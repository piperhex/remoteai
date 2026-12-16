// Lightweight read-only DOM element and document representations shared by `lite.ts`,
// `lite-doc.ts`, and `xml.ts` (`buildXml`). Kept free of runtime imports from `xml.ts` so the
// module graph stays acyclic.
import type { XmlDocument, XmlElement } from './xml';

// Characters XML 1.0 cannot carry (`./xml-chars` re-exports these; they live here so every
// serializer shares the module it already loads). `\b`, `\v` and `\f` are U+0008, U+000B and
// U+000C; with the u flag a surrogate range matches only unpaired surrogates.

const NON_XML_RE = /[\0-\b\v\f\x0E-\x1F\uFFFE\uFFFF\uD800-\uDFFF]/u;
const NON_XML_RE_G = /[\0-\b\v\f\x0E-\x1F\uFFFE\uFFFF\uD800-\uDFFF]/gu;

/** `text` without the characters XML 1.0 cannot carry; what DrawingML text keeps of them. */
export const stripNonXml = (text: string): string =>
	NON_XML_RE.test(text) ? text.replace(NON_XML_RE_G, '') : text;

/** Whether `text` holds a character XML 1.0 cannot carry. */
export const hasNonXml = (text: string): boolean => NON_XML_RE.test(text);

/** XML 1.0 reserved `xml:` prefix namespace URI. */
export const XML_NS = 'http://www.w3.org/XML/1998/namespace';
/** XML Namespaces 1.0 reserved `xmlns` namespace URI. */
export const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

/** DOM-compatible attribute descriptor exposed by {@link LiteElement.attributes}. */
export interface LiteAttr {
	readonly name: string;
	readonly localName: string;
	readonly prefix: string | null;
	readonly namespaceURI: string | null;
	readonly value: string;
}

/** DOM `NamedNodeMap`-compatible array of {@link LiteAttr}s supporting `.item()`, indexing, and iteration. */
export class LiteAttrList extends Array<LiteAttr> {
	item(index: number): LiteAttr | null {
		return index >= 0 && index < this.length ? (this[index] ?? null) : null;
	}

	getNamedItem(name: string): LiteAttr | null {
		for (let i = 0; i < this.length; i++) {
			const attr = this[i];
			if (attr && attr.name === name) return attr;
		}
		return null;
	}

	getNamedItemNS(ns: string | null, localName: string): LiteAttr | null {
		const targetNs = ns || null;
		for (let i = 0; i < this.length; i++) {
			const attr = this[i];
			if (attr && attr.localName === localName && attr.namespaceURI === targetNs) return attr;
		}
		return null;
	}
}

const EMPTY_ATTRS: LiteAttrList = new LiteAttrList();

/** A text node is kept as its decoded string; elements are {@link LiteElement}s. */
export type LiteNode = LiteElement | string;

/**
 * Thrown at markup the lightweight parser declines to handle so the caller can fall back to the
 * full DOM parser (`parseXml`).
 */
export class LiteDeclinedError extends Error {
	constructor() {
		super('The XML input needs the full parser');
		this.name = 'LiteDeclinedError';
	}
}

export class LiteElement {
	readonly nodeType = 1;
	readonly prefix: string | null;
	parentNode: LiteElement | null = null;
	readonly childNodes: LiteNode[] = [];
	/** Attribute names and values, alternating (elements carry few attributes). */
	readonly attrs: string[];
	/** Inclusive start offset of this element in its source string, when `recordSpans` was set. */
	sourceStart?: number;
	/** Exclusive end offset of this element in its source string, when `recordSpans` was set. */
	sourceEnd?: number;
	/** Start offset of this element's inner content, when `recordSpans` was set. */
	innerStart?: number;
	/** End offset of this element's inner content, when `recordSpans` was set. */
	innerEnd?: number;
	/** @internal Active namespace scope map (shared immutable reference with parent when unchanged). */
	_ns?: ReadonlyMap<string, string>;
	/** @internal Normalized source string when `recordSpans` was enabled. */
	_source?: string;
	/** @internal Index inside `parentNode.childNodes` for O(1) `nextSibling` lookups (-1 when unset). */
	_siblingIndex = -1;
	private _attrsCache?: LiteAttrList;

	constructor(
		readonly tagName: string,
		readonly localName: string,
		readonly namespaceURI: string | null,
		prefix?: string | null,
		attrs?: string[],
	) {
		this.attrs = attrs ?? [];
		this.prefix =
			prefix !== undefined
				? prefix
				: tagName.length > localName.length
					? tagName.slice(0, tagName.length - localName.length - 1)
					: null;
	}

	get nodeName(): string {
		return this.tagName;
	}

	lookupNamespaceURI(prefix: string | null): string | null {
		if (prefix === 'xml') return XML_NS;
		if (prefix === 'xmlns') return XMLNS_NS;
		return this._ns?.get(prefix ?? '') ?? null;
	}

	get firstChild(): LiteNode | null {
		return this.childNodes[0] ?? null;
	}

	get lastChild(): LiteNode | null {
		const nodes = this.childNodes;
		return nodes.length > 0 ? (nodes[nodes.length - 1] ?? null) : null;
	}

	/** DOM `removeChild`; serialization reads `childNodes`, so the child leaves the output. */
	removeChild<T extends LiteNode>(child: T): T {
		const index = this.childNodes.indexOf(child);
		if (index < 0) throw new Error('The node to be removed is not a child of this node.');
		this.childNodes.splice(index, 1);
		if (typeof child !== 'string') {
			child.parentNode = null;
			child._siblingIndex = -1;
		}
		return child;
	}

	get nextSibling(): LiteNode | null {
		const siblings = this.parentNode?.childNodes;
		if (!siblings) return null;
		const cached = this._siblingIndex;
		if (cached >= 0 && siblings[cached] === this) {
			return siblings[cached + 1] ?? null;
		}
		const index = siblings.indexOf(this);
		if (index >= 0) this._siblingIndex = index;
		return index >= 0 ? (siblings[index + 1] ?? null) : null;
	}

	get textContent(): string {
		const nodes = this.childNodes;
		if (nodes.length === 1 && typeof nodes[0] === 'string') return nodes[0];
		let out = '';
		for (let i = 0; i < nodes.length; i++) {
			const node = nodes[i];
			if (node !== undefined) out += typeof node === 'string' ? node : node.textContent;
		}
		return out;
	}

	get attributes(): LiteAttrList {
		if (this._attrsCache) return this._attrsCache;
		const attrs = this.attrs;
		if (attrs.length === 0) return EMPTY_ATTRS;
		const nsMap = this._ns;
		const list = new LiteAttrList();
		for (let i = 0; i < attrs.length; i += 2) {
			const name = attrs[i]!;
			const value = attrs[i + 1]!;
			if (name === 'xmlns') {
				list.push({ name, localName: 'xmlns', prefix: null, namespaceURI: XMLNS_NS, value });
				continue;
			}
			const colon = name.indexOf(':');
			if (colon > 0) {
				const prefix = name.slice(0, colon);
				const localName = name.slice(colon + 1);
				const namespaceURI =
					prefix === 'xmlns' ? XMLNS_NS : prefix === 'xml' ? XML_NS : (nsMap?.get(prefix) ?? null);
				list.push({ name, localName, prefix, namespaceURI, value });
			} else {
				// XML Namespaces 1.0 section 6.2: default namespace does not apply to unprefixed attributes.
				list.push({ name, localName: name, prefix: null, namespaceURI: null, value });
			}
		}
		this._attrsCache = list;
		return list;
	}

	getAttribute(name: string): string | null {
		const attrs = this.attrs;
		for (let i = 0; i < attrs.length; i += 2) if (attrs[i] === name) return attrs[i + 1] ?? null;
		return null;
	}

	hasAttribute(name: string): boolean {
		return this.getAttribute(name) !== null;
	}

	getAttributeNS(ns: string | null, local: string): string | null {
		const attrs = this.attrs;
		if (!ns) {
			for (let i = 0; i < attrs.length; i += 2) {
				const name = attrs[i]!;
				if (name === local && name !== 'xmlns' && name.indexOf(':') < 0)
					return attrs[i + 1] ?? null;
			}
			return null;
		}
		if (ns === XML_NS) {
			const expectedLen = local.length + 4;
			for (let i = 0; i < attrs.length; i += 2) {
				const name = attrs[i]!;
				if (name.length === expectedLen && name.startsWith('xml:') && name.endsWith(local))
					return attrs[i + 1] ?? null;
			}
			return null;
		}
		if (ns === XMLNS_NS) {
			for (let i = 0; i < attrs.length; i += 2) {
				const name = attrs[i]!;
				if (
					local === 'xmlns'
						? name === 'xmlns'
						: name.length === local.length + 6 && name.startsWith('xmlns:') && name.endsWith(local)
				)
					return attrs[i + 1] ?? null;
			}
			return null;
		}
		const nsMap = this._ns;
		if (!nsMap) return null;
		for (let i = 0; i < attrs.length; i += 2) {
			const name = attrs[i]!;
			const colon = name.indexOf(':');
			if (
				colon > 0 &&
				name.length - colon - 1 === local.length &&
				name.endsWith(local) &&
				nsMap.get(name.slice(0, colon)) === ns
			) {
				return attrs[i + 1] ?? null;
			}
		}
		return null;
	}

	hasAttributeNS(ns: string | null, local: string): boolean {
		return this.getAttributeNS(ns, local) !== null;
	}

	getElementsByTagNameNS(ns: string | null, localName: string): LiteElement[] {
		const out: LiteElement[] = [];
		const anyNs = ns === '*';
		const anyLocal = localName === '*';
		const targetNs = ns || null;
		const visit = (parent: LiteElement): void => {
			const nodes = parent.childNodes;
			for (let i = 0; i < nodes.length; i++) {
				const node = nodes[i];
				if (node && typeof node !== 'string') {
					if (
						(anyLocal || node.localName === localName) &&
						(anyNs || node.namespaceURI === targetNs)
					) {
						out.push(node);
					}
					if (node.childNodes.length > 0) visit(node);
				}
			}
		};
		visit(this);
		return out;
	}

	getElementsByTagName(tagName: string): LiteElement[] {
		const out: LiteElement[] = [];
		const anyTag = tagName === '*';
		const visit = (parent: LiteElement): void => {
			const nodes = parent.childNodes;
			for (let i = 0; i < nodes.length; i++) {
				const node = nodes[i];
				if (node && typeof node !== 'string') {
					if (anyTag || node.tagName === tagName) out.push(node);
					if (node.childNodes.length > 0) visit(node);
				}
			}
		};
		visit(this);
		return out;
	}

	/** This element typed as a DOM element for readers written against the read-only DOM subset. */
	asElement(): XmlElement {
		return this as unknown as XmlElement;
	}
}

export class LiteDocument {
	readonly nodeType = 9;
	readonly childNodes: readonly LiteElement[];

	constructor(
		readonly documentElement: LiteElement,
		readonly source: string,
	) {
		this.childNodes = [documentElement];
	}

	getElementsByTagNameNS(ns: string | null, localName: string): LiteElement[] {
		const root = this.documentElement;
		const anyNs = ns === '*';
		const anyLocal = localName === '*';
		const targetNs = ns || null;
		const matchesRoot =
			(anyLocal || root.localName === localName) && (anyNs || root.namespaceURI === targetNs);
		const descendants = root.getElementsByTagNameNS(ns, localName);
		return matchesRoot ? [root, ...descendants] : descendants;
	}

	getElementsByTagName(tagName: string): LiteElement[] {
		const root = this.documentElement;
		const matchesRoot = tagName === '*' || root.tagName === tagName;
		const descendants = root.getElementsByTagName(tagName);
		return matchesRoot ? [root, ...descendants] : descendants;
	}

	asDocument(): XmlDocument {
		return this as unknown as XmlDocument;
	}
}

/**
 * Slices the raw source XML for a {@link LiteElement} parsed with `recordSpans: true`.
 * Returns `undefined` when spans were not recorded or the element is not a `LiteElement`.
 */
export function sliceSourceXml(element: XmlElement, source?: string): string | undefined {
	if (
		!(element instanceof LiteElement) ||
		element.sourceStart === undefined ||
		element.sourceEnd === undefined
	)
		return undefined;
	const text = source ?? element._source;
	return text !== undefined ? text.slice(element.sourceStart, element.sourceEnd) : undefined;
}

/**
 * Slices the raw inner XML between an element's start and end tags when parsed with
 * `recordSpans: true`. Returns `undefined` if unavailable.
 */
export function sliceInnerSourceXml(element: XmlElement, source?: string): string | undefined {
	if (
		!(element instanceof LiteElement) ||
		element.innerStart === undefined ||
		element.innerEnd === undefined
	)
		return undefined;
	const text = source ?? element._source;
	return text !== undefined ? text.slice(element.innerStart, element.innerEnd) : undefined;
}

const ESC_TEXT = /[&<>\r]/;
const ESC_ATTR = /[&<>"\r\n\t]/;

export function escapeText(value: string): string {
	if (!ESC_TEXT.test(value)) return value;
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/\r/g, '&#13;');
}

export function escapeAttr(value: string): string {
	if (!ESC_ATTR.test(value)) return value;
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/\r/g, '&#13;')
		.replace(/\n/g, '&#10;')
		.replace(/\t/g, '&#9;');
}

const EMPTY_BINDINGS: ReadonlyMap<string, string> = new Map();

function writeLiteElement(
	el: LiteElement,
	emitted: ReadonlyMap<string, string>,
	out: string[],
): void {
	out.push('<', el.tagName);
	let nextEmitted = emitted;
	let cloned = false;
	const ensureMutable = (): Map<string, string> => {
		if (!cloned) {
			nextEmitted = new Map(emitted);
			cloned = true;
		}
		return nextEmitted as Map<string, string>;
	};
	const attrs = el.attrs;
	// First record any namespace declarations explicitly present on this element.
	for (let i = 0; i < attrs.length; i += 2) {
		const name = attrs[i]!;
		const value = attrs[i + 1]!;
		if (name === 'xmlns') {
			ensureMutable().set('', value);
		} else if (name.startsWith('xmlns:')) {
			ensureMutable().set(name.slice(6), value);
		}
	}
	// Emit element attributes in order, synthesizing any inherited attribute prefix bindings just
	// before the attribute that uses them (matching @xmldom/xmldom XMLSerializer).
	const scope = el._ns;
	for (let i = 0; i < attrs.length; i += 2) {
		const name = attrs[i]!;
		const value = attrs[i + 1]!;
		const colon = name.indexOf(':');
		if (colon > 0) {
			const prefix = name.slice(0, colon);
			if (prefix !== 'xml' && prefix !== 'xmlns') {
				const attrNs = scope?.get(prefix);
				if (attrNs && nextEmitted.get(prefix) !== attrNs) {
					ensureMutable().set(prefix, attrNs);
					out.push(' xmlns:', prefix, '="', escapeAttr(attrNs), '"');
				}
			}
		}
		out.push(' ', name, '="', escapeAttr(value), '"');
	}
	// Synthesize inherited namespace declaration for this element's own prefix or default namespace
	// after its explicit attributes (matching @xmldom/xmldom XMLSerializer).
	if (el.prefix) {
		const ns = el.namespaceURI;
		if (ns && nextEmitted.get(el.prefix) !== ns) {
			ensureMutable().set(el.prefix, ns);
			out.push(' xmlns:', el.prefix, '="', escapeAttr(ns), '"');
		}
	} else {
		const currentDefault = nextEmitted.get('') ?? '';
		const desiredDefault = el.namespaceURI ?? '';
		if (currentDefault !== desiredDefault) {
			ensureMutable().set('', desiredDefault);
			out.push(' xmlns="', escapeAttr(desiredDefault), '"');
		}
	}
	const kids = el.childNodes;
	if (kids.length === 0) {
		out.push('/>');
		return;
	}
	out.push('>');
	for (let i = 0; i < kids.length; i++) {
		const child = kids[i];
		if (child === undefined) continue;
		if (typeof child === 'string') out.push(escapeText(child));
		else writeLiteElement(child, nextEmitted, out);
	}
	out.push('</', el.tagName, '>');
}

/**
 * Fast serializer for a {@link LiteElement} subtree, emitting inherited namespace declarations so
 * the fragment can be parsed standalone. Passing `alreadyBound` omits declarations already in
 * scope on an enclosing root (such as chart root bindings).
 */
export function serializeLiteElement(
	element: LiteElement,
	alreadyBound?: ReadonlyMap<string, string>,
): string {
	const out: string[] = [];
	writeLiteElement(element, alreadyBound ?? EMPTY_BINDINGS, out);
	// A value parsed from a character reference XML cannot carry (`&#1;`) is dropped on the way out.
	return stripNonXml(out.join(''));
}

/** Fast serializer for a {@link LiteDocument}. */
export function serializeLiteDocument(doc: LiteDocument): string {
	return serializeLiteElement(doc.documentElement);
}
