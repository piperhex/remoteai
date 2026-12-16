import type JSZip from 'jszip';
import { partNameKey } from '../../opc/part-names';
import { parseRelationshipsPart, resolvePartPath } from '../../opc/relationships';
import { NS, parseXml, type XmlElement } from '../../xml/index';
import { decodeXstring } from '../../xml/xstring';
import { childrenNamed } from './sheet-cells';

const workbook = 'xl/workbook.xml';
const strict = 'http://purl.oclc.org/ooxml/officeDocument/relationships';

async function relationships(zip: JSZip) {
	const xml = await zip.file('xl/_rels/workbook.xml.rels')?.async('string');
	const records = xml ? parseRelationshipsPart(xml) : [];
	const byId = new Map(records.map((rel) => [rel.id, rel]));
	if (byId.size !== records.length) throw new Error('Ambiguous embedded workbook relationships.');
	return byId;
}

/** Preserve tab order, visibility and original casing independently of the part name. */
export async function worksheetEntries(zip: JSZip) {
	const result: { name: string; path: string; visible: boolean }[] = [];
	const xml = await zip.file(workbook)?.async('string');
	if (!xml) return result;
	const rels = await relationships(zip);
	const names = new Set<string>();
	const paths = new Set<string>();
	const root = parseXml(xml, { label: 'Workbook' }).documentElement;
	if (root?.localName !== 'workbook') return result;
	for (const sheets of childrenNamed(root, 'sheets')) {
		for (const sheet of childrenNamed(sheets, 'sheet')) {
			const name = decodeXstring(sheet.getAttribute('name') ?? '');
			const key = name.toLowerCase();
			if (!key || names.has(key)) throw new Error('Ambiguous worksheet name.');
			names.add(key);
			const id = sheet.getAttributeNS(NS.r, 'id') ?? sheet.getAttributeNS(strict, 'id');
			const rel = id && rels.get(id);
			if (!rel || rel.mode !== 'Internal') throw new Error('Missing worksheet relationship.');
			const path = resolvePartPath(workbook, rel.target);
			const part = partNameKey(path);
			if (paths.has(part)) throw new Error('Ambiguous worksheet target.');
			paths.add(part);
			const state = sheet.getAttribute('state');
			if (rel.type === `${NS.r}/worksheet` || rel.type === `${strict}/worksheet`)
				result.push({ name, path, visible: !state || state === 'visible' });
		}
	}
	return result;
}

/** The strings table may have a custom path. Only fall back to the conventional
 * name when no relationship was supplied, never when an explicit one is broken. */
export async function sharedStringItems(zip: JSZip): Promise<XmlElement[]> {
	const records = [...(await relationships(zip)).values()].filter(
		(rel) => rel.type === `${NS.r}/sharedStrings` || rel.type === `${strict}/sharedStrings`,
	);
	const rel = records[0];
	if (records.length > 1 || rel?.mode === 'External')
		throw new Error('Invalid shared strings relationship.');
	const path = rel ? resolvePartPath(workbook, rel.target) : 'xl/sharedStrings.xml';
	const xml = await zip.file(path)?.async('string');
	if (!xml && rel) throw new Error('Missing shared strings part.');
	return xml ? childrenNamed(parseXml(xml).documentElement ?? undefined, 'si') : [];
}
