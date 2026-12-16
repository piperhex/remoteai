// [MS-XLSB] 2.1.7.25 and 2.2.7.4.1. Read only workbook links and their cached
// values. The path stays a relationship. It is never opened during conversion.
import { buildContentTypesXml } from '../../opc/content-types';
import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import {
	buildRelationshipsXml,
	nextRelationshipId,
	relationshipsPartFor,
} from '../../opc/relationships';
import { NS } from '../../xml/index';
import {
	MAX_LINK_CELLS,
	MAX_LINK_PART_BYTES,
	MAX_LINK_SHEETS,
	MAX_LINKS,
} from '../links/external-read';
import { cacheXml, EXTERNAL_LINK_TYPE } from '../links/external-write';
import { linksReadBy, renumberLinks } from '../links/external-refs';
import type { CellValue, ExternalDefinedName, ExternalLink, Workbook } from '../model';
import { CONTENT_TYPES, SourceIndex } from '../read/package';
import { XML_HEADER, escapeAttr } from '../write/xml-out';
import { patchChartFormulas } from '../write/carried-refs';
import { RT } from './ids';
import { externalNamesXml, projectExternalNames, readExternalName } from './external-names';
import { Cursor, MAX_COL, MAX_ROW, readRecords, XlsbError } from './records';
import { binaryCellError } from './sheet';
import type { XlsbBook } from './workbook';

type Cache = { cells: Map<string, CellValue>; refreshError?: boolean; uncached?: true };
const BOOK = 'xl/workbook.xml';
const encoder = new TextEncoder();

function cachedValue(cursor: Cursor, type: number): CellValue | undefined {
	switch (type) {
		case RT.externCellBlank:
			return null;
		case RT.externCellReal: {
			const value = cursor.f64();
			return Number.isFinite(value) ? value : undefined;
		}
		case RT.externCellBool:
			return cursor.u8() !== 0;
		case RT.externCellError:
			return binaryCellError(cursor.u8());
		case RT.externCellString: {
			const text = cursor.wide();
			return text.length <= 32767 ? text : undefined;
		}
	}
	return undefined;
}

function readLink(
	source: SourceIndex,
	path: string,
	maxRecords: number,
	part: string,
	book: string,
	qualified: Map<number, string>,
	warn: (message: string) => void,
): ExternalLink | undefined {
	const bytes = source.bytes(path);
	if (!bytes || bytes.length > MAX_LINK_PART_BYTES) return;
	const records = readRecords(bytes, path, maxRecords);
	const first = records[0];
	if (first?.type !== RT.beginSupBook || records.at(-1)?.type !== RT.endSupBook) return;
	const header = new Cursor(first.data, path);
	if (header.u16() !== 0) return; // DDE and OLE are not workbook links.
	const id = header.nullableWide();
	const rel = id && source.rels(path).get(id);
	if (!rel || rel.mode !== 'External' || rel.type !== REL.externalLinkPath || !rel.target) return;
	if (header.remaining && header.nullableWide() !== undefined) return;
	const sheetNames: string[] = [];
	const entries: (ExternalDefinedName | undefined)[] = [];
	const sheets: Cache[] = [];
	let cache: Cache | undefined;
	let row = -1;
	let count = 0;
	let extra = source.rels(path).size > 1;
	const visited = new Set<number>();
	for (let i = 1; i < records.length - 1; i++) {
		const record = records[i]!;
		const cursor = new Cursor(record.data, path);
		const type = record.type;
		if (type === RT.supTabs) {
			const size = cursor.u32();
			if (sheetNames.length || !size || size > MAX_LINK_SHEETS) return;
			const seen = new Set<string>();
			for (let n = 0; n < size; n++) {
				const name = cursor.wide();
				if (
					!name ||
					name.length > 31 ||
					seen.has(name.toLowerCase()) ||
					/[\u0000-\u001f\\/:?*[\]]/.test(name)
				)
					return;
				seen.add(name.toLowerCase());
				sheetNames.push(name);
				sheets.push({ cells: new Map(), uncached: true });
			}
		} else if (type === RT.supNameStart) {
			if (cache || entries.length >= MAX_LINK_CELLS) return;
			const entry = readExternalName(records, i, path, sheetNames, book);
			entries.push(entry);
			// Count even a damaged name. Later PtgNameX tokens still use their original ordinals.
			if (entry) i += 3;
			continue;
		} else if (type === RT.externTableStart) {
			const index = cursor.u32();
			if (cache || visited.has(index)) return;
			cache = sheets[index];
			if (!cache) return;
			visited.add(index);
			delete cache.uncached;
			if (cursor.u8() & 1) cache.refreshError = true;
			row = -1;
		} else if (type === RT.externTableEnd) {
			if (!cache) return;
			cache = undefined;
		} else if (type === RT.externRowHdr) {
			const next = cursor.u32();
			if (!cache || next <= row || next > MAX_ROW) return;
			row = next;
		} else if (type >= RT.externCellBlank && type <= RT.externCellString) {
			const col = cursor.u32();
			if (!cache || row < 0 || col > MAX_COL || ++count > MAX_LINK_CELLS) return;
			const value = cachedValue(cursor, type);
			const key = `${row}:${col}`;
			if (value === undefined || cache.cells.has(key)) return;
			if (value !== null) cache.cells.set(key, value);
		} else {
			extra = true;
			continue;
		}
		if (cursor.remaining) return;
	}
	if (cache || !sheetNames.length) return;
	const definedNames = projectExternalNames(entries, sheetNames, book, qualified);
	if (extra || definedNames.length !== entries.length)
		warn(
			'Some external defined names or additional external link metadata were not converted from .xlsb.',
		);
	return {
		kind: 'workbook',
		part,
		target: rel.target,
		sheetNames,
		sheets,
		...(definedNames.length ? { definedNames } : {}),
	};
}

/** Install XML parts in the same source graph the regular link editor and writer use. */
export function attachExternalLinks(
	workbook: Workbook,
	book: XlsbBook,
	source: SourceIndex,
	main: string,
	maxRecords: number,
	warn: (message: string) => void,
): ((xml: string) => string) | undefined {
	const rels = source.rels(main);
	const parts = workbook.source?.parts ?? new Map<string, Uint8Array>();
	const projected = new SourceIndex(parts);
	const types = projected.contentTypes;
	const out = projected.rels(BOOK);
	const links: ExternalLink[] = [];
	const seen = new Set<string>();
	const refs: string[] = [];
	const skipped = () =>
		warn(
			'Some external links could not be converted from .xlsb. Affected formulas keep their saved values.',
		);
	for (const [slot, id] of book.externalSources ?? []) {
		const rel = rels.get(id);
		const path = rel?.type === REL.externalLink && source.target(main, rel);
		if (!path || !/\.bin$/i.test(path) || seen.has(path) || seen.size >= MAX_LINKS) {
			skipped();
			continue;
		}
		seen.add(path);
		const index = links.length + 1;
		const part = `xl/externalLinks/externalLink${index}.xml`;
		let link: ExternalLink | undefined;
		const definedNames = new Map<number, string>();
		try {
			link = readLink(source, path, maxRecords, part, String(index), definedNames, warn);
		} catch (error) {
			if (!(error instanceof XlsbError)) throw error;
		}
		if (!link) {
			skipped();
			continue;
		}
		const { names, data } = cacheXml(link, '');
		const xml = encoder.encode(
			`${XML_HEADER}<externalLink xmlns="${NS.x}" xmlns:r="${NS.r}">` +
				`<externalBook r:id="rId1">${names}${externalNamesXml(link.definedNames)}${data}</externalBook></externalLink>`,
		);
		if (xml.length > MAX_LINK_PART_BYTES) {
			skipped();
			continue;
		}
		links.push(link);
		// Sheet identities survive a failed refresh. Retain the formula so Update Values
		// can recover it, and let the calculation engine keep its last result meanwhile.
		(book.externalBooks ??= new Map()).set(slot, { index, names: link.sheetNames, definedNames });
		const ref = nextRelationshipId(new Set(out.keys()));
		out.set(ref, { id: ref, type: REL.externalLink, target: `/${part}`, mode: 'Internal' });
		refs.push(`<externalReference r:id="${ref}"/>`);
		parts.set(part, xml);
		types.overrides.set(`/${part}`, EXTERNAL_LINK_TYPE);
		parts.set(
			relationshipsPartFor(part),
			encoder.encode(
				buildRelationshipsXml(
					new Map([
						[
							'rId1',
							{ type: REL.externalLinkPath, target: link.target, mode: 'External' as const },
						],
					]),
				),
			),
		);
	}
	if (
		links.length !== [...rels.values()].filter((r) => r.type === REL.externalLink).length ||
		links.length !== book.links.filter((type) => type === 'external').length
	)
		skipped();
	const patch = chartLinkPatch(book, warn);
	if (!links.length) return patch;
	// This XML is synthesized for the converted package. VBA and other links keep their ids.
	const props = workbook.codeName
		? `<workbookPr codeName="${escapeAttr(workbook.codeName)}"/>`
		: '';
	parts.set(
		BOOK,
		encoder.encode(
			`<workbook xmlns="${NS.x}" xmlns:r="${NS.r}">${props}` +
				`<externalReferences>${refs.join('')}</externalReferences></workbook>`,
		),
	);
	parts.set(relationshipsPartFor(BOOK), encoder.encode(buildRelationshipsXml(out)));
	if (!types.overrides.has(`/${BOOK}`)) types.overrides.set(`/${BOOK}`, CONTENT_TYPES.workbook);
	types.defaults.set('xml', CONTENT_TYPES.xml);
	types.defaults.set('rels', CONTENT_TYPES.rels);
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(types)));
	workbook.source = { parts };
	workbook.externalLinks = links;
	return patch;
}

// Binary cell formulas use XTI slots, but DrawingML formulas already contain
// one-based external workbook indexes. Skipping a link must never retarget them.
function chartLinkPatch(book: XlsbBook, warn: (message: string) => void) {
	const indexes = new Map<number, number>();
	let original = 0;
	book.links.forEach((kind, slot) => {
		if (kind !== 'external') return;
		original++;
		const index = book.externalBooks?.get(slot)?.index;
		if (index !== undefined) indexes.set(original, index);
	});
	if (indexes.size === original) return undefined;
	return (xml: string) =>
		patchChartFormulas(xml, (formula) => {
			if (!formula.includes('[')) return formula;
			const reads = linksReadBy(formula);
			if (
				reads.some((index) => !indexes.has(index)) ||
				(!reads.length && /\[\d+\]/.test(formula))
			) {
				warn(
					'A chart refers to a missing external workbook. Its reference was replaced with #REF!.',
				);
				return '#REF!';
			}
			return renumberLinks(formula, (index) => indexes.get(index));
		});
}
