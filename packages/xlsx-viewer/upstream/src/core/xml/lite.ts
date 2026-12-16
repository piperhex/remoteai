// A small, fast reader for large, plain XML fragments (such as a worksheet's `<sheetData>`) plus
// re-exports of the full-document fast parser (`parseLiteDocument`, `parseReadOnlyXml`) and
// DOM-compatible `LiteElement` / `LiteDocument` primitives.
import type { XmlElement } from './xml';
import { LiteDeclinedError, LiteElement } from './lite-node';
import { decodeXmlEntities, isXmlSpace, matchesCloseTag } from './lite-doc';
import { normalizeXmlLineEndings } from './line-endings';

export {
	LiteAttrList,
	LiteDeclinedError,
	LiteDocument,
	LiteElement,
	XMLNS_NS,
	XML_NS,
	serializeLiteDocument,
	serializeLiteElement,
	sliceInnerSourceXml,
	sliceSourceXml,
	type LiteAttr,
	type LiteNode,
} from './lite-node';
export {
	parseLiteDocument,
	parseReadOnlyXml,
	type LiteDocumentOptions,
	type ReadOnlyXmlOptions,
} from './lite-doc';

const ATTR_SPACE = /[\t\n\r]/;
const ATTR_SPACE_G = /[\t\n\r]/g;
/** `parseXml` refuses a part holding these anywhere, even quoted in a comment or CDATA. */
const DECLARATIONS = /<!DOCTYPE|<!ENTITY/i;

/** Namespaces in scope by prefix (`''` is the default namespace). */
export type LiteNamespaces = Readonly<Record<string, string>>;

/**
 * Parses the content of one element (its children) into the container {@link LiteElement}
 * `container`, resolving element prefixes through `namespaces`. Returns undefined when the
 * fragment uses markup this reader does not handle or is malformed.
 */
export function parseLiteFragment(
	xml: string,
	container: LiteElement,
	namespaces: LiteNamespaces,
): LiteElement | undefined {
	const nsMap = new Map(Object.entries(namespaces));
	const source = normalizeXmlLineEndings(xml);
	const stack: LiteElement[] = [container];
	let top = container;
	const n = source.length;
	let pos = 0;
	while (pos < n) {
		const lt = source.indexOf('<', pos);
		const end = lt < 0 ? n : lt;
		if (end > pos) {
			const text = decodeXmlEntities(source.slice(pos, end));
			if (text === undefined) return undefined;
			top.childNodes.push(text);
		}
		if (lt < 0) break;
		const next = source.charCodeAt(lt + 1);
		if (next === 33) {
			const after = skipCommentOrCdata(source, lt, top);
			if (after < 0) return undefined;
			pos = after;
			continue;
		}
		if (next === 47) {
			const gt = source.indexOf('>', lt);
			if (gt < 0 || stack.length < 2 || !matchesCloseTag(source, lt + 2, gt, top.tagName))
				return undefined;
			stack.pop();
			top = stack[stack.length - 1] as LiteElement;
			pos = gt + 1;
			continue;
		}
		const afterTag = readStartTag(source, lt + 1, nsMap, top, stack);
		if (afterTag < 0) return undefined;
		top = stack[stack.length - 1] as LiteElement;
		pos = afterTag;
	}
	return stack.length === 1 ? container : undefined;
}

/**
 * The child elements of a fragment, read as {@link parseLiteFragment} reads them but built one at
 * a time: each is complete when it is yielded and the next is read only when asked for, so a
 * large fragment (the rows of a worksheet) never exists as one tree. Where `parseLiteFragment`
 * returns undefined, the iteration throws a {@link LiteDeclinedError}, possibly after some
 * elements have been yielded.
 */
export function* liteChildElements(
	xml: string,
	namespaces: LiteNamespaces,
): Generator<XmlElement, void, undefined> {
	const nsMap = new Map(Object.entries(namespaces));
	const source = normalizeXmlLineEndings(xml);
	const root = new LiteElement('', '', null);
	const level = root.childNodes;
	const stack: LiteElement[] = [root];
	let top = root;
	const n = source.length;
	let pos = 0;
	while (pos < n) {
		if (level.length && stack.length === 1) {
			for (let idx = 0; idx < level.length; idx++) {
				const item = level[idx];
				if (item && typeof item !== 'string') yield item.asElement();
			}
			level.length = 0;
		}
		const lt = source.indexOf('<', pos);
		const end = lt < 0 ? n : lt;
		if (end > pos) {
			const text = decodeXmlEntities(source.slice(pos, end));
			if (text === undefined) throw new LiteDeclinedError();
			top.childNodes.push(text);
		}
		if (lt < 0) break;
		const next = source.charCodeAt(lt + 1);
		if (next === 33) {
			const after = skipCommentOrCdata(source, lt, top);
			if (after < 0) throw new LiteDeclinedError();
			pos = after;
			continue;
		}
		if (next === 47) {
			const gt = source.indexOf('>', lt);
			if (gt < 0 || stack.length < 2 || !matchesCloseTag(source, lt + 2, gt, top.tagName))
				throw new LiteDeclinedError();
			stack.pop();
			top = stack[stack.length - 1] as LiteElement;
			pos = gt + 1;
			continue;
		}
		const afterTag = readStartTag(source, lt + 1, nsMap, top, stack);
		if (afterTag < 0) throw new LiteDeclinedError();
		top = stack[stack.length - 1] as LiteElement;
		pos = afterTag;
	}
	if (stack.length !== 1) throw new LiteDeclinedError();
	for (let idx = 0; idx < level.length; idx++) {
		const item = level[idx];
		if (item && typeof item !== 'string') yield item.asElement();
	}
}

/**
 * Reads the comment or CDATA section at `lt` (a `<!`), adding CDATA text to `parent`, and returns
 * the position after it; -1 for other `<!` markup, an unterminated section, a comment with `--`
 * inside or a `-` before its end, which XML forbids, or a section quoting a declaration (the full
 * parser then decides).
 */
function skipCommentOrCdata(source: string, lt: number, parent: LiteElement): number {
	if (source.startsWith('<!--', lt)) {
		const end = source.indexOf('-->', lt + 4);
		if (end < 0) return -1;
		const body = source.slice(lt + 4, end);
		if (body.includes('--') || body.endsWith('-') || DECLARATIONS.test(body)) return -1;
		return end + 3;
	}
	if (source.startsWith('<![CDATA[', lt)) {
		const end = source.indexOf(']]>', lt + 9);
		if (end < 0) return -1;
		const text = source.slice(lt + 9, end);
		if (DECLARATIONS.test(text)) return -1;
		parent.childNodes.push(text);
		return end + 3;
	}
	return -1;
}

/** Reads a start tag from just after its `<`, appending it to `parent` (and `stack` if not self-closing). Returns next index, or -1 if declined. */
function readStartTag(
	source: string,
	from: number,
	namespaces: ReadonlyMap<string, string>,
	parent: LiteElement,
	stack: LiteElement[],
): number {
	const n = source.length;
	let i = from;
	let colon = -1;
	while (i < n) {
		const code = source.charCodeAt(i);
		if (isXmlSpace(code) || code === 62 || code === 47) break;
		if (code === 58) {
			if (colon >= 0) return -1;
			colon = i;
		} else if (code === 60 || code === 33 || code === 63) return -1;
		i++;
	}
	if (i === from || colon === from || colon === i - 1) return -1;
	const tagName = source.slice(from, i);
	const prefix = colon < 0 ? '' : source.slice(from, colon);
	const ns = namespaces.get(prefix);
	if (ns === undefined && prefix) return -1;
	const element = new LiteElement(
		tagName,
		colon < 0 ? tagName : source.slice(colon + 1, i),
		ns || null,
		prefix || null,
	);
	element._ns = namespaces;
	element.parentNode = parent;
	const attrs = element.attrs;
	for (;;) {
		while (i < n && isXmlSpace(source.charCodeAt(i))) i++;
		if (i >= n) return -1;
		const code = source.charCodeAt(i);
		if (code === 62) {
			element._siblingIndex = parent.childNodes.length;
			parent.childNodes.push(element);
			stack.push(element);
			return i + 1;
		}
		if (code === 47) {
			if (source.charCodeAt(i + 1) !== 62) return -1;
			element._siblingIndex = parent.childNodes.length;
			parent.childNodes.push(element);
			return i + 2;
		}
		// Scan attribute name directly up to space or '='.
		const nameStart = i;
		let attrColon = -1;
		while (i < n) {
			const ac = source.charCodeAt(i);
			if (ac === 61 || isXmlSpace(ac)) break;
			if (ac === 60 || ac === 62 || ac === 47 || ac === 34 || ac === 39) return -1;
			if (ac === 58 && attrColon < 0) attrColon = i;
			i++;
		}
		const nameEnd = i;
		if (nameEnd === nameStart) return -1;
		while (i < n && isXmlSpace(source.charCodeAt(i))) i++;
		if (source.charCodeAt(i) !== 61) return -1;
		const name = source.slice(nameStart, nameEnd);
		if (name.charCodeAt(0) === 120 && name.startsWith('xmlns')) return -1;
		// The DOM parser rejects an attribute prefix that is not declared (`xml` always is).
		if (attrColon >= 0) {
			const attrPrefix = source.slice(nameStart, attrColon);
			if (attrPrefix && attrPrefix !== 'xml' && !namespaces.get(attrPrefix)) return -1;
		}
		let q = i + 1;
		while (q < n && isXmlSpace(source.charCodeAt(q))) q++;
		const quoteCode = source.charCodeAt(q);
		if (quoteCode !== 34 && quoteCode !== 39) return -1;
		const close = source.indexOf(quoteCode === 34 ? '"' : "'", q + 1);
		if (close < 0) return -1;
		const raw = source.slice(q + 1, close);
		if (raw.includes('<')) return -1;
		for (let k = 0; k < attrs.length; k += 2) {
			if (attrs[k] === name) return -1;
		}
		const normalized = ATTR_SPACE.test(raw) ? raw.replace(ATTR_SPACE_G, ' ') : raw;
		const value = decodeXmlEntities(normalized);
		if (value === undefined) return -1;
		attrs.push(name, value);
		i = close + 1;
		const after = source.charCodeAt(i);
		if (i < n && !isXmlSpace(after) && after !== 62 && after !== 47) return -1;
	}
}
