// Saving the external links edited in Data > Edit Links: removed links leave the package, a changed
// source rewrites the part's relationships and an updated link rewrites its cached values. Links
// the user did not touch are carried byte for byte.
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { NS, buildXml, elements, first, parseXml, relAttr, type XmlElement } from '../../xml/index';
import type { Workbook, ExternalLink, CellValue } from '../model';
import { columnLabel } from '../address';
import type { SourceIndex } from '../read/source-index';
import { RelationshipSet, type PackageWriter } from '../write/package-writer';
import { escapeAttr, escapeText, xstring } from '../write/xml-out';
import { externalNameOf } from './external-read';

export const EXTERNAL_LINK_TYPE =
	'application/vnd.openxmlformats-officedocument.spreadsheetml.externalLink+xml';

/** The workbook relationship ids of links that were removed (their `externalReference` goes too). */
export function removedLinkRelIds(
	workbook: Workbook,
	source: SourceIndex | undefined,
	bookPart: string | undefined,
): Set<string> {
	const removed = new Set(workbook.dataLinks?.removedParts ?? []);
	const ids = new Set<string>();
	if (!removed.size || !source || !bookPart) return ids;
	for (const [id, rel] of source.rels(bookPart))
		if (
			rel.type === RELATIONSHIP_TYPES.externalLink &&
			removed.has(source.target(bookPart, rel) ?? '')
		)
			ids.add(id);
	return ids;
}

/** A Windows path becomes the `file:///` address Excel writes; anything else is kept. */
export function linkAddress(target: string): string {
	const text = target.trim();
	return /^(?:[A-Za-z]:[\\/]|\\\\)/.test(text) ? `file:///${text}` : text;
}

const typeCode = (value: CellValue): { t?: string; v: string } => {
	if (typeof value === 'number') return { v: String(value) };
	if (typeof value === 'boolean') return { t: 'b', v: value ? '1' : '0' };
	if (typeof value === 'string') return { t: 'str', v: xstring(value) };
	return value && 'error' in value ? { t: 'e', v: value.error } : { v: '' };
};

/** The `sheetNames` and `sheetDataSet` elements for a link's cached values. */
export function cacheXml(link: ExternalLink, prefix: string): { names: string; data: string } {
	const names = `<${prefix}sheetNames>${link.sheetNames
		.map((n) => `<${prefix}sheetName val="${escapeAttr(n)}"/>`)
		.join('')}</${prefix}sheetNames>`;
	const sheets = link.sheets
		.map((sheet, id) => {
			if (sheet.uncached) return '';
			const refresh = sheet.refreshError ? ' refreshError="1"' : '';
			if (sheet.refreshError && !sheet.cells.size)
				return `<${prefix}sheetData sheetId="${id}"${refresh}/>`;
			const rows = new Map<number, [number, CellValue][]>();
			for (const [key, value] of sheet.cells) {
				const [row, col] = key.split(':').map(Number) as [number, number];
				const list = rows.get(row) ?? [];
				list.push([col, value]);
				rows.set(row, list);
			}
			const body = [...rows]
				.sort((a, b) => a[0] - b[0])
				.map(([row, cells]) => {
					const items = cells
						.sort((a, b) => a[0] - b[0])
						.map(([col, value]) => {
							const { t, v } = typeCode(value);
							const ref = `${columnLabel(col)}${row + 1}`;
							return `<${prefix}cell r="${ref}"${t ? ` t="${t}"` : ''}><${prefix}v>${escapeText(v)}</${prefix}v></${prefix}cell>`;
						})
						.join('');
					return `<${prefix}row r="${row + 1}">${items}</${prefix}row>`;
				})
				.join('');
			return `<${prefix}sheetData sheetId="${id}"${refresh}>${body}</${prefix}sheetData>`;
		})
		.join('');
	return { names, data: sheets ? `<${prefix}sheetDataSet>${sheets}</${prefix}sheetDataSet>` : '' };
}

/** Edit the two owned children of CT_ExternalBook. Keep defined names, their
 * sheet indexes and extension data, including on a prefixed or empty book. */
function patchCache(book: XmlElement, link: ExternalLink): void {
	const { names, data } = cacheXml(link, '');
	const incoming = parseXml(
		`<externalBook xmlns="${NS.x}">${names}${data}</externalBook>`,
	).documentElement;
	for (const key of ['sheetNames', 'sheetDataSet']) {
		const old = first(book, key, NS.x);
		const next = first(incoming, key, NS.x);
		if (!next) {
			if (old) book.removeChild(old);
			continue;
		}
		const copy = book.ownerDocument!.importNode(next, true);
		if (old) book.replaceChild(copy, old);
		else {
			const before = elements(book).find(
				(child) =>
					child.localName === 'extLst' ||
					(key === 'sheetNames' &&
						(child.localName === 'definedNames' || child.localName === 'sheetDataSet')),
			);
			book.insertBefore(copy, before ?? null);
		}
	}
}

/** Change only the book's own relationship. Excel can store secondary
 * addresses alongside it. None may redirect a subsequent refresh to the old file. */
function patchTarget(
	writer: PackageWriter,
	source: SourceIndex,
	link: ExternalLink,
	book: XmlElement,
): void {
	const primary = relAttr(book, 'id');
	if (!primary) throw new Error('The link does not exist.');
	const links = source.rels(link.part);
	const alternates = new Set<string>();
	for (const group of Array.from(book.getElementsByTagNameNS('*', 'alternateUrls'))) {
		for (const item of elements(group)) {
			const id = relAttr(item, 'id');
			if (id) alternates.add(id);
		}
		group.parentNode?.removeChild(group);
	}
	for (const node of Array.from(book.getElementsByTagName('*'))) {
		const id = relAttr(node, 'id');
		if (id) alternates.delete(id);
	}
	const set = new RelationshipSet();
	for (const [id, rel] of links) {
		if (id !== primary && !alternates.has(id)) set.keep(id, rel);
	}
	set.keep(primary, {
		type: RELATIONSHIP_TYPES.externalLinkPath,
		target: linkAddress(link.target),
		mode: 'External',
	});
	writer.rels(link.part, set);
}

/** Patch only changed targets. Retain unknown attributes and children, refusing
 * to overwrite a different name if the source list no longer matches. */
function patchNames(book: XmlElement, link: ExternalLink): void {
	const list = first(book, 'definedNames', NS.x);
	const names = link.definedNames;
	if (!list || !names) throw new Error('The link does not exist.');
	let at = 0;
	for (const node of elements(list)) {
		const original = externalNameOf(node, link.sheetNames.length);
		if (!original) continue;
		const entry = names[at++];
		if (!entry || entry.name !== original.name || entry.sheetId !== original.sheetId)
			throw new Error('This link has no unique workbook source.');
		if (entry.changed && entry.refersTo !== undefined)
			node.setAttribute('refersTo', entry.refersTo);
	}
	if (at !== names.length) throw new Error('This link has no unique workbook source.');
}

/** Writes the links whose target or cached values were edited; call after the carry. */
export function writeEditedLinks(
	writer: PackageWriter,
	workbook: Workbook,
	source: SourceIndex | undefined,
): void {
	for (const link of workbook.dataLinks?.externalLinks ?? []) {
		const namesChanged = link.definedNames?.some((name) => name.changed);
		if (!(link.targetChanged || link.cacheChanged || namesChanged)) continue;
		const xml = source?.text(link.part);
		if (!source || !xml || !writer.has(link.part)) throw new Error('The link does not exist.');
		const doc = parseXml(xml, { label: 'XLSX external link' });
		const book = first(doc.documentElement, 'externalBook', NS.x);
		if (!book) throw new Error('The link does not exist.');
		if (link.targetChanged) patchTarget(writer, source, link, book);
		if (namesChanged) patchNames(book, link);
		if (link.cacheChanged) patchCache(book, link);
		writer.add(link.part, buildXml(doc), source.contentType(link.part) ?? EXTERNAL_LINK_TYPE);
	}
}
