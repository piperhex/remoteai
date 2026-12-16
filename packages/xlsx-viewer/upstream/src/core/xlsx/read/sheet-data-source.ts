// A worksheet's `<sheetData>` holds nearly all of its XML (every cell). Building a full DOM for it
// dominated opening a large workbook, so the cell data is cut out of the part and read with the
// lightweight fragment reader, one row at a time so that only the current row exists as elements;
// the rest of the part (views, columns, formatting, ...) still goes through the DOM. Only plain
// markup takes this path, with element prefixes declared on the root: comments and CDATA sections
// may appear anywhere, but nested namespace declarations, processing instructions in the cell data
// or anything else the light reader declines is parsed whole, as before, so the result is the same
// either way. The strings of the shared strings part are read the same way (`rootChildren`).
import { liteChildElements, NS, type LiteNamespaces, type XmlElement } from '../../xml/index';
import { normalizeNamespaceUri } from '../../xml/strict-namespace-map';

export interface SplitSheetData {
	/** The part with `<sheetData>` emptied, for the DOM parser. */
	xml: string;
	/**
	 * The children of `<sheetData>` (its rows), readable through the same DOM subset as parsed
	 * ones and built one at a time while iterating. Markup the light reader declines throws a
	 * `LiteDeclinedError` from the iteration, possibly after some rows: the part must then be
	 * read whole.
	 */
	rows: Iterable<XmlElement>;
	/**
	 * Raw rows eligible for scalar scanning, and the XML reader for a suffix starting at a row
	 * boundary.
	 */
	plain?: {
		data: string;
		/** The namespaces the cell data's prefixes resolve through. */
		namespaces: LiteNamespaces;
		/** The rows of `data` from `offset` (to `end`), through the XML reader. */
		rowsFrom(offset: number, end?: number): Iterable<XmlElement>;
	};
}

const ROOT = /^\uFEFF?(?:\s*<\?[^]*?\?>)?\s*<([A-Za-z_][\w.:-]*)((?:\s[^>]*)?)>/;
/**
 * One attribute of the root start tag whose value the DOM parser reads as written: no character
 * or entity reference, no `<`, and no tab or line break (attribute value normalization turns those
 * into spaces).
 */
const ROOT_ATTRIBUTE =
	/\s+([A-Za-z_][\w.-]*(?::[A-Za-z_][\w.-]*)?)\s*=\s*(?:"([^"<&\t\r\n]*)"|'([^'<&\t\r\n]*)')/y;
const OPEN = /<((?:[A-Za-z_][\w.-]*:)?)sheetData(?=[\s/>])/;
const OPEN_G = /<((?:[A-Za-z_][\w.-]*:)?)sheetData(?=[\s/>])/g;

/**
 * The namespaces declared on the root element, or undefined when it cannot be read the way the DOM
 * parser reads it.
 */
function rootNamespaces(
	xml: string,
	namespaceUri: (uri: string) => string = (uri) => uri,
): LiteNamespaces | undefined {
	const root = ROOT.exec(xml.slice(0, 8192));
	if (!root) return undefined;
	// No prototype: a prefix is read from the file, and `constructor` must not look declared.
	const out: Record<string, string> = Object.create(null);
	// Attribute by attribute, so a value that only looks like a declaration (`a=" xmlns='...'"`)
	// declares nothing, and a value the DOM parser would change (`ma&#105;n`), a duplicate name or
	// anything else unreadable sends the part to the DOM parser instead of resolving no element.
	// trimEnd, not a `\s*$` pattern: that retries from every space of a long run.
	let attributes = (root[2] ?? '').trimEnd();
	if (attributes.endsWith('/')) attributes = attributes.slice(0, -1).trimEnd();
	const names = new Set<string>();
	let at = 0;
	ROOT_ATTRIBUTE.lastIndex = 0;
	for (
		let match = ROOT_ATTRIBUTE.exec(attributes);
		match;
		match = ROOT_ATTRIBUTE.exec(attributes)
	) {
		const name = match[1] ?? '';
		if (names.has(name)) return undefined;
		names.add(name);
		const value = match[2] ?? match[3] ?? '';
		if (name === 'xmlns') out[''] = namespaceUri(value);
		else if (name.startsWith('xmlns:')) out[name.slice(6)] = namespaceUri(value);
		at = ROOT_ATTRIBUTE.lastIndex;
	}
	return at === attributes.length ? out : undefined;
}

const SPECIAL = /<[!?]/g;
const SECTIONS: readonly (readonly [open: string, close: string])[] = [
	['<!--', '-->'],
	['<![CDATA[', ']]>'],
	['<?', '?>'],
];

/**
 * `xml` with its comments and CDATA sections replaced by spaces of the same length, so a search for
 * tags never matches text inside them and every position still points into `xml`; undefined for a
 * declaration (`<!DOCTYPE`, ...) or an unterminated section.
 */
function blankComments(xml: string): string | undefined {
	if (!xml.includes('<!--') && !xml.includes('<![CDATA[')) return xml;
	const pieces: string[] = [];
	let copied = 0;
	SPECIAL.lastIndex = 0;
	for (let match = SPECIAL.exec(xml); match; match = SPECIAL.exec(xml)) {
		const at = match.index;
		const section = SECTIONS.find(([open]) => xml.startsWith(open, at));
		if (!section) return undefined;
		const [open, close] = section;
		const end = xml.indexOf(close, at + open.length);
		if (end < 0) return undefined;
		const after = end + close.length;
		// Processing instructions are only stepped over: the root's declaration stays readable.
		if (open !== '<?') {
			pieces.push(xml.slice(copied, at), ' '.repeat(after - at));
			copied = after;
		}
		SPECIAL.lastIndex = after;
	}
	pieces.push(xml.slice(copied));
	return pieces.join('');
}

/** `parseXml` refuses a part holding these anywhere, even in a comment outside the root. */
const DECLARATIONS = /<!DOCTYPE|<!ENTITY/i;

/**
 * The children of a part's root element (the strings of the shared strings part), read by the
 * light reader one at a time like the rows of {@link SplitSheetData}, with the namespaces declared
 * on the root; undefined when the part must go to the DOM parser (a declaration, a self-closing
 * root, anything but whitespace, comments and an XML declaration around the root).
 */
export function rootChildren(xml: string): Iterable<XmlElement> | undefined {
	if (DECLARATIONS.test(xml)) return undefined;
	const plain = blankComments(xml);
	if (plain === undefined) return undefined;
	const namespaces = rootNamespaces(plain);
	const root = ROOT.exec(plain.slice(0, 8192));
	if (!namespaces || !root || (root[2] ?? '').trimEnd().endsWith('/')) return undefined;
	const close = plain.lastIndexOf(`</${root[1] ?? ''}`);
	if (close < root[0].length || !/^<\/[^\s>]+\s*>\s*$/.test(plain.slice(close))) return undefined;
	const content = xml.slice(root[0].length, close);
	return { [Symbol.iterator]: () => liteChildElements(content, namespaces) };
}

/** Where the cell data of a worksheet part starts, for the light reader. */
export interface SheetDataStart {
	/** The namespaces declared on the root, which the cell data's prefixes resolve through. */
	namespaces: LiteNamespaces;
	/** `sheetData` with its prefix, as its end tag names it. */
	tagName: string;
	/** The position just after the `<sheetData>` start tag. */
	contentStart: number;
}

/** The `<sheetData>` start tag in `plain` (comments blanked), or undefined when it cannot be read. */
function findSheetData(
	plain: string,
	namespaceUri?: (uri: string) => string,
): SheetDataStart | undefined {
	const namespaces = rootNamespaces(plain, namespaceUri);
	const open = OPEN.exec(plain);
	if (!namespaces || !open) return undefined;
	const prefix = (open[1] ?? '').slice(0, -1);
	if (prefix && namespaces[prefix] === undefined) return undefined;
	const tagName = `${open[1] ?? ''}sheetData`;
	const openEnd = plain.indexOf('>', open.index);
	if (openEnd < 0) return undefined;
	const attributes = plain.slice(open.index + tagName.length + 1, openEnd);
	if (attributes.trimEnd().endsWith('/') || attributes.includes('xmlns')) return undefined;
	return { namespaces, tagName, contentStart: openEnd + 1 };
}

/**
 * The start of the cell data in `head`, the beginning of a worksheet part read in pieces:
 * undefined while `head` does not reach the end of the `<sheetData>` start tag, `false` when the
 * light reader cannot take the cell data and the part must be parsed whole.
 */
export function sheetDataStart(head: string): SheetDataStart | false | undefined {
	const plain = blankComments(head);
	if (plain === undefined) return undefined;
	const open = OPEN.exec(plain);
	if (!open || plain.indexOf('>', open.index) < 0) return undefined;
	return findSheetData(plain, normalizeNamespaceUri) ?? false;
}

/** Splits the cell data from a worksheet part, or undefined when the whole part must be parsed. */
export function splitSheetData(xml: string): SplitSheetData | undefined {
	// Tags are found in `plain` (comments and CDATA blanked); the parts are cut from `xml`.
	const plain = blankComments(xml);
	const start = plain === undefined ? undefined : findSheetData(plain);
	if (plain === undefined || !start) return undefined;
	const { namespaces, tagName, contentStart } = start;
	const close = plain.indexOf(`</${tagName}`, contentStart);
	OPEN_G.lastIndex = contentStart - 1;
	if (close < 0 || OPEN_G.test(plain)) return undefined;
	const data = xml.slice(contentStart, close);
	const rowsFrom = (offset: number, end?: number) =>
		liteChildElements(data.slice(offset, end), namespaces);
	return {
		xml: xml.slice(0, contentStart) + xml.slice(close),
		rows: { [Symbol.iterator]: () => rowsFrom(0) },
		...(tagName === 'sheetData' &&
			namespaces[''] === NS.x && { plain: { data, namespaces, rowsFrom } }),
	};
}
