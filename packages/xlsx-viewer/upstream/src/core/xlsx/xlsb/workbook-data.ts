// Custom XML and modern comments can already be XML inside a binary workbook.
// Retain the data store as a unit and use the ordinary SpreadsheetML thread model.
import { buildContentTypesXml } from '../../opc/content-types';
import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import {
	buildRelationshipsXml,
	parseRelationshipsPart,
	relationshipsPartFor,
} from '../../opc/relationships';
import { NS, parseXml } from '../../xml/index';
import type { Workbook, Worksheet } from '../model';
import { attachThreads, parsePersons } from '../read/comments';
import { CONTENT_TYPES, SourceIndex } from '../read/package';

const PROPERTIES = 'application/vnd.openxmlformats-officedocument.customxmlproperties+xml';
const BOOK = 'xl/workbook.xml';

/** The data can be in a workbook-specific encoding. Never decode or reserialize it. */
function dataStore(source: SourceIndex, item: string): string[] | undefined {
	if (
		!/^customXml\/[\w .-]+\.xml$/i.test(item) ||
		!source.byteLength(item) ||
		source.contentType(item)?.toLowerCase() !== CONTENT_TYPES.xml
	)
		return;
	const rels = source.actual(relationshipsPartFor(item));
	if (!source.has(rels)) return [item];
	const links = parseRelationshipsPart(source.text(rels) ?? '');
	if (!links.length) return [item, rels];
	const link = links[0]!;
	if (links.length !== 1 || link.type !== REL.customXmlProps) return;
	const props = source.target(item, link);
	if (
		!props ||
		!/^customXml\/[\w .-]+\.xml$/i.test(props) ||
		!source.byteLength(props) ||
		source.contentType(props)?.toLowerCase() !== PROPERTIES ||
		source.has(relationshipsPartFor(props))
	)
		return;
	return [item, rels, props];
}

function leafXml(
	source: SourceIndex,
	path: string,
	mime: string,
	name: string,
): string | undefined {
	if (
		!path ||
		source.has(relationshipsPartFor(path)) ||
		source.contentType(path)?.toLowerCase() !== mime.toLowerCase()
	)
		return;
	const xml = source.text(path);
	if (!xml) return;
	const root = parseXml(xml).documentElement;
	return root.localName === name && root.namespaceURI === NS.tc ? xml : undefined;
}

function optional<T>(read: () => T): T | undefined {
	try {
		return read();
	} catch (error) {
		if (error instanceof Error && error.name === 'XmlLimitError') throw error;
		return undefined;
	}
}

export function retainWorkbookData(
	workbook: Workbook,
	source: SourceIndex,
	main: string,
	threads: ReadonlyMap<Worksheet, string[]>,
	warn: (message: string) => void,
): void {
	const parts = workbook.source!.parts;
	const projected = new SourceIndex(parts);
	const types = projected.contentTypes;
	const links = projected.rels(BOOK);
	const incoming = [...source.rels(main).values()];
	let next = links.size;
	const add = (type: string, path: string) => {
		let id: string;
		do id = `rId${++next}`;
		while (links.has(id));
		links.set(id, { id, type, mode: 'Internal', target: `/${path}` });
	};
	const count = links.size;
	const claimed = new Set<string>();
	for (const link of incoming) {
		if (link.type !== REL.customXml) continue;
		const item = source.target(main, link);
		const paths = item && optional(() => dataStore(source, item));
		if (!item || !paths || paths.some((path) => projected.has(path) || claimed.has(path))) {
			if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
			warn('Some custom XML data could not be copied. Keep the original .xlsb file.');
			continue;
		}
		for (const path of paths) {
			claimed.add(path);
			parts.set(path, source.bytes(path)!);
			if (!/\.rels$/i.test(path)) types.overrides.set(`/${path}`, source.contentType(path)!);
		}
		add(REL.customXml, item);
	}
	if (threads.size) {
		const owners = incoming.filter((link) => link.type === REL.person);
		const owner = owners.length === 1 && owners[0] ? source.target(main, owners[0]) : undefined;
		const xml = owner
			? optional(() => leafXml(source, owner, CONTENT_TYPES.persons, 'personList'))
			: undefined;
		const people = parsePersons(xml);
		const used = new Set<string>();
		if (!xml) warn('Some comment authors could not be converted. Keep the original .xlsb file.');
		for (const [sheet, paths] of threads) {
			const path = paths.length === 1 ? paths[0] : undefined;
			const loaded =
				path &&
				!used.has(path) &&
				optional(() => {
					const data = leafXml(source, path, CONTENT_TYPES.threadedComments, 'ThreadedComments');
					return data && attachThreads(sheet, data, people, xml);
				});
			if (loaded && path) used.add(path);
			else
				warn(
					`Some threaded comments on "${sheet.name}" could not be converted. Keep the original .xlsb file.`,
				);
		}
		if (owner && xml && used.size) {
			const path = 'xl/persons/person.xml';
			parts.set(path, source.bytes(owner)!);
			types.overrides.set(`/${path}`, CONTENT_TYPES.persons);
			add(REL.person, path);
		}
	}
	if (links.size === count) return;
	const encoder = new TextEncoder();
	types.defaults.set('rels', CONTENT_TYPES.rels);
	parts.set(relationshipsPartFor(BOOK), encoder.encode(buildRelationshipsXml(links)));
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(types)));
}
