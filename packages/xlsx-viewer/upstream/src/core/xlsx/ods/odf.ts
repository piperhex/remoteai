// Shared helpers of the OpenDocument Spreadsheet (.ods / .fods) reader and writer: namespaces,
// DOM access and ODF length parsing. Reading uses the shared XML parser, which refuses DTD and
// entity declarations, so no external entity is ever resolved.
import { stripNonXml } from '../../xml/xml-chars';

export const NS = {
	office: 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
	table: 'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
	text: 'urn:oasis:names:tc:opendocument:xmlns:text:1.0',
	style: 'urn:oasis:names:tc:opendocument:xmlns:style:1.0',
	fo: 'urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0',
	svg: 'urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0',
	draw: 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0',
	chart: 'urn:oasis:names:tc:opendocument:xmlns:chart:1.0',
	number: 'urn:oasis:names:tc:opendocument:xmlns:datastyle:1.0',
	meta: 'urn:oasis:names:tc:opendocument:xmlns:meta:1.0',
	config: 'urn:oasis:names:tc:opendocument:xmlns:config:1.0',
	manifest: 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0',
	xlink: 'http://www.w3.org/1999/xlink',
	dc: 'http://purl.org/dc/elements/1.1/',
	calcext: 'urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0',
	tableooo: 'http://openoffice.org/2009/table',
	loext: 'urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0',
} as const;

export const ODS_MIME = 'application/vnd.oasis.opendocument.spreadsheet';
export const ODS_TEMPLATE_MIME = 'application/vnd.oasis.opendocument.spreadsheet-template';

export const isOdsMime = (mime: string): boolean => mime === ODS_MIME || mime === ODS_TEMPLATE_MIME;

/**
 * The children of `parent` as text (string) or element nodes. The light parser keeps text as
 * plain strings and has no cheap `nextSibling`, so children are always read by index.
 */
export function childNodes(parent: Element | null | undefined): (string | Element)[] {
	const out: (string | Element)[] = [];
	const nodes = parent?.childNodes as unknown as ArrayLike<unknown> | undefined;
	if (!nodes) return out;
	for (let i = 0; i < nodes.length; i++) {
		const node = nodes[i] as string | Node;
		if (typeof node === 'string') out.push(node);
		else if (node.nodeType === 1) out.push(node as Element);
		else if (node.nodeType === 3 || node.nodeType === 4) out.push(node.nodeValue ?? '');
	}
	return out;
}

/** The child elements of `parent`. */
export function kids(parent: Element | null | undefined): Element[] {
	return childNodes(parent).filter((n): n is Element => typeof n !== 'string');
}

export const is = (el: Element, ns: string, local: string): boolean =>
	el.namespaceURI === ns && el.localName === local;

/** The first child element with this name. */
export const child = (parent: Element | null | undefined, ns: string, local: string) =>
	kids(parent).find((el) => is(el, ns, local));

export const attr = (el: Element | null | undefined, ns: string, local: string) =>
	el?.getAttributeNS(ns, local) ?? undefined;

/** A non-negative integer attribute, `fallback` when missing or malformed. */
export function intAttr(el: Element, ns: string, local: string, fallback: number): number {
	const raw = attr(el, ns, local);
	if (raw === undefined || !/^\d{1,10}$/.test(raw)) return fallback;
	return Number(raw);
}

const UNIT_POINTS: Record<string, number> = {
	pt: 1,
	cm: 72 / 2.54,
	mm: 72 / 25.4,
	in: 72,
	pc: 12,
	px: 0.75,
};

/** An ODF length (`1.5cm`, `14pt`, `0.3in`) in points, or undefined. */
export function lengthToPoints(raw: string | undefined): number | undefined {
	const m = /^\s*(-?(?:\d*\.)?\d+(?:[eE][+-]?\d+)?)\s*(pt|cm|mm|in|pc|px)\s*$/.exec(raw ?? '');
	if (!m) return undefined;
	const value = Number(m[1]) * (UNIT_POINTS[m[2] as string] as number);
	return Number.isFinite(value) ? value : undefined;
}

export const pointsToCm = (pt: number): number => (pt / 72) * 2.54;

/**
 * Escapes text for an XML text node or a double-quoted attribute: markup characters become
 * character references, and characters XML cannot carry are dropped (ODF has no escape for them).
 */
export const esc = (text: string): string =>
	stripNonXml(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Highest cell count a load stores; repeated cells are expanded only up to this. */
export const MAX_ODS_CELLS = 2_000_000;
/** Cells that hold only formatting; a hostile file can repeat them without limit. */
export const MAX_ODS_EMPTY_CELLS = 500_000;
/** Row records (hidden, sized or grouped rows) read per workbook. */
export const MAX_ODS_ROW_RECORDS = 200_000;
/** Largest run of styled but empty cells kept from one repeat. */
export const MAX_EMPTY_STYLED_RUN = 4_096;
