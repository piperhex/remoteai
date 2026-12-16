// Reads the external links of a package (`xl/externalLinks/*`): the linked file, its sheet names
// and the cell values Excel cached for the formulas that read it. Reading is bounded: a part with
// more cells or sheets than any real workbook references is cut and reported, never expanded.
import { NS, elements, parseXml, type XmlElement } from '../../xml/index';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { parseAddress } from '../address';
import {
	isErrorCode,
	type CellValue,
	type ExternalDefinedName,
	type ExternalLink,
	type Workbook,
} from '../model';
import { SourceIndex } from '../read/source-index';
import { att, decodeEscapes } from '../read/xml-util';

/** Most cached cells kept per link, and sheets per link. */
export const MAX_LINK_CELLS = 250_000;
export const MAX_LINK_SHEETS = 512;
/** Most links read; a workbook never has this many `externalReference` elements. */
export const MAX_LINKS = 1024;
export const MAX_LINK_PART_BYTES = 64 * 1024 * 1024;

const relId = (element: XmlElement | undefined): string | undefined =>
	element?.getAttributeNS(NS.r, 'id') || undefined;

const named = (parent: XmlElement, local: string): XmlElement | undefined =>
	elements(parent).find((child) => child.localName === local);

function cellValue(type: string | undefined, text: string): CellValue {
	if (type === 'b') return text === '1' || text.toLowerCase() === 'true';
	if (type === 'e') return isErrorCode(text) ? { error: text } : { error: '#VALUE!' };
	if (type === 'str' || type === 's') return decodeEscapes(text);
	const n = Number(text);
	return text.trim() !== '' && Number.isFinite(n) ? n : decodeEscapes(text);
}

function readSheetData(book: XmlElement, count: number): ExternalLink['sheets'] {
	const sheets = Array.from({ length: count }, () => ({
		uncached: true,
		cells: new Map<string, CellValue>(),
	})) as { uncached?: true; refreshError?: boolean; cells: Map<string, CellValue> }[];
	let budget = MAX_LINK_CELLS;
	const dataSet = named(book, 'sheetDataSet');
	if (!dataSet) return sheets;
	for (const data of elements(dataSet)) {
		if (data.localName !== 'sheetData') continue;
		const id = Number(att(data, 'sheetId'));
		const sheet = Number.isInteger(id) && id >= 0 ? sheets[id] : undefined;
		if (!sheet) continue;
		delete sheet.uncached;
		if (att(data, 'refreshError') === '1' || att(data, 'refreshError') === 'true')
			sheet.refreshError = true;
		for (const row of elements(data))
			for (const cell of elements(row)) {
				if (cell.localName !== 'cell') continue;
				if (budget <= 0) {
					sheet.refreshError = true;
					break;
				}
				const at = parseAddress(att(cell, 'r') ?? '');
				if (!at) continue;
				const value = named(cell, 'v');
				if (value)
					sheet.cells.set(
						`${at.row}:${at.col}`,
						cellValue(att(cell, 't'), value.textContent ?? ''),
					);
				budget--;
			}
	}
	return sheets;
}

/** Names remain in their original XML on save, including any unsupported formulas. */
export function externalNameOf(
	element: XmlElement,
	count: number,
): ExternalDefinedName | undefined {
	if (element.localName !== 'definedName' || element.namespaceURI !== NS.x) return;
	const name = att(element, 'name');
	if (!name || name.length > 255) return;
	const result: ExternalDefinedName = { name };
	const scope = att(element, 'sheetId');
	if (scope !== undefined) {
		if (!/^\d+$/.test(scope) || Number(scope) >= count) return;
		result.sheetId = Number(scope);
	}
	const refersTo = att(element, 'refersTo');
	if (refersTo !== undefined) result.refersTo = refersTo;
	return result;
}

function readLink(source: SourceIndex, part: string): ExternalLink {
	const empty: ExternalLink = { part, kind: 'unknown', target: '', sheetNames: [], sheets: [] };
	const size = source.byteLength(part) ?? 0;
	const xml = size > MAX_LINK_PART_BYTES ? undefined : source.text(part);
	if (!xml) return empty;
	let root: XmlElement;
	try {
		root = parseXml(xml, { label: 'XLSX external link' }).documentElement;
	} catch {
		return empty;
	}
	const book = named(root, 'externalBook');
	if (!book) {
		const kind = named(root, 'ddeLink') ? 'dde' : named(root, 'oleLink') ? 'ole' : 'unknown';
		return { ...empty, kind };
	}
	const names = named(book, 'sheetNames');
	const sheetNames = names
		? elements(names)
				.filter((n) => n.localName === 'sheetName')
				.slice(0, MAX_LINK_SHEETS)
				.map((n) => att(n, 'val') ?? '')
		: [];
	const id = relId(book);
	const rel = id ? source.rels(part).get(id) : undefined;
	const definedNames: ExternalDefinedName[] = [];
	const list = named(book, 'definedNames');
	if (list) {
		for (const entry of elements(list)) {
			const name = externalNameOf(entry, sheetNames.length);
			if (name) definedNames.push(name);
			if (definedNames.length > MAX_LINK_CELLS) return empty;
		}
	}
	return {
		part,
		kind: 'workbook',
		target: rel?.target ?? '',
		sheetNames,
		...(definedNames.length ? { definedNames } : {}),
		sheets: readSheetData(book, sheetNames.length),
	};
}

/** The links of the loaded package in index order, ignoring edits (see `externalLinksOf`). */
export function readExternalLinks(workbook: Workbook): readonly ExternalLink[] {
	const parts = workbook.source?.parts;
	if (!parts) return [];
	const source = new SourceIndex(parts, workbook.source?.archive);
	const book = source.workbookPart();
	const links: ExternalLink[] = [];
	const xml = book ? source.text(book) : undefined;
	if (book && xml && xml.includes('externalReference')) {
		try {
			const root = parseXml(xml, { label: 'XLSX workbook' }).documentElement;
			const list = named(root, 'externalReferences');
			for (const item of list ? elements(list) : []) {
				const rel = source.rels(book).get(relId(item) ?? '');
				const part =
					rel?.type === RELATIONSHIP_TYPES.externalLink ? source.target(book, rel) : undefined;
				if (links.length >= MAX_LINKS) break;
				// A reference without a readable part still takes its index: formulas count `[n]` by position.
				links.push(
					part
						? readLink(source, part)
						: { part: '', kind: 'unknown', target: '', sheetNames: [], sheets: [] },
				);
			}
		} catch {
			// An unreadable workbook part has no readable links.
		}
	}
	return links;
}

/** The startup prompt setting: the edited one, else the source `workbookPr updateLinks`. */
export function startupPromptOf(workbook: Workbook): 'userSet' | 'never' | 'always' {
	if (workbook.dataLinks?.startupPrompt) return workbook.dataLinks.startupPrompt;
	const parts = workbook.source?.parts;
	if (!parts) return 'userSet';
	const source = new SourceIndex(parts, workbook.source?.archive);
	const book = source.workbookPart();
	const xml = book ? source.text(book) : undefined;
	const match = xml ? /<workbookPr\b[^>]*\bupdateLinks="(userSet|never|always)"/.exec(xml) : null;
	return (match?.[1] as 'userSet' | 'never' | 'always' | undefined) ?? 'userSet';
}
