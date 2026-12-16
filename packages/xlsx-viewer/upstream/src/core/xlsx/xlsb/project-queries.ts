import { buildContentTypesXml } from '../../opc/content-types';
import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import {
	buildRelationshipsXml,
	nextRelationshipId,
	relationshipsPartFor,
} from '../../opc/relationships';
import { NS, buildXml, children, first, parseXml } from '../../xml/index';
import { MAX_CONNECTION_BYTES } from '../links/connections-read';
import { nameRange } from '../links/query-targets';
import type { Workbook, Worksheet } from '../model';
import { CONTENT_TYPES, SourceIndex } from '../read/package';
import { readBinaryConnections } from './connections';
import { projectSheet } from './project-sheet';
import { readQueryTable } from './query-table';
import { XlsbError } from './records';
import type { BinaryTables } from './tables';

const BOOK = 'xl/workbook.xml';
const CONNECTIONS = 'xl/connections.xml';
const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
const encoder = new TextEncoder();
type TableQuery = BinaryTables['queries'][number];

function readPart<T>(
	source: SourceIndex,
	path: string | undefined,
	type: string,
	parse: (data: Uint8Array, path: string) => T,
): T | undefined {
	if (
		!path ||
		!/\.bin$/i.test(path) ||
		source.has(relationshipsPartFor(path)) ||
		source.contentType(path)?.toLowerCase() !== `application/vnd.ms-excel.${type}` ||
		(source.byteLength(path) ?? 0) > MAX_CONNECTION_BYTES
	)
		return;
	const data = source.bytes(path);
	if (!data) return;
	try {
		return parse(data, path);
	} catch (error) {
		if (!(error instanceof XlsbError)) throw error;
		return undefined;
	}
}

/** Only change a static table into a live query table once every column
 * points at its corresponding field in an admitted query. */
function bindTable(projected: SourceIndex, query: TableQuery): string | undefined {
	const path = query.table.partName;
	if (!path || projected.has(relationshipsPartFor(path))) return;
	const source = projected.text(path);
	if (!source) return;
	const doc = parseXml(source);
	const root = doc.documentElement;
	const list = first(root, 'tableColumns', NS.x);
	if (!list) return;
	const columns = children(list, 'tableColumn', NS.x);
	if (columns.length !== query.fields.size) return;
	for (const node of columns) {
		const id = query.fields.get(Number(node.getAttribute('id')));
		if (!id) return;
		node.setAttribute('queryTableFieldId', String(id));
	}
	root.setAttribute('tableType', 'queryTable');
	return buildXml(doc);
}

export function attachQueries(
	workbook: Workbook,
	source: SourceIndex,
	main: string,
	ranges: ReadonlyMap<Worksheet, string>,
	tables: BinaryTables['queries'],
	max: number,
	warn: (message: string) => void,
): void {
	const skipped = () => {
		if (workbook.vba?.hasProject) workbook.requiresMacroCopy = true;
		warn(
			'Some data connections or query settings could not be converted. Keep the original .xlsb file.',
		);
	};
	const incoming = [...source.rels(main).values()].filter((rel) => rel.type === REL.connections);
	const path = incoming.length === 1 ? source.target(main, incoming[0]!) : undefined;
	const connections = readPart(source, path, 'connections', (data, part) =>
		readBinaryConnections(data, part, max),
	);
	if (!connections) return skipped();
	const accepted = connections.ids;
	const data = encoder.encode(connections.xml);
	if (data.length > MAX_CONNECTION_BYTES) return skipped();
	if (connections.extra) skipped();
	const parts = workbook.source!.parts;
	const projected = new SourceIndex(parts);
	const types = projected.contentTypes;
	const links = projected.rels(BOOK);
	const id = nextRelationshipId(new Set(links.keys()));
	links.set(id, { id, type: REL.connections, target: `/${CONNECTIONS}`, mode: 'Internal' });
	parts.set(CONNECTIONS, data);
	parts.set(relationshipsPartFor(BOOK), encoder.encode(buildRelationshipsXml(links)));
	types.overrides.set(`/${CONNECTIONS}`, MIME + 'connections+xml');
	types.defaults.set('rels', CONTENT_TYPES.rels);
	const seen = new Set<string>();
	const targets = new Map<Worksheet, { type: string; part: string }[]>();
	function add(sheet: Worksheet, owner: string, table?: TableQuery) {
		const queries = [...source.rels(owner).values()].filter((rel) => rel.type === REL.queryTable);
		if (table && queries.length !== 1) return skipped();
		for (const link of queries) {
			const path = source.target(owner, link);
			if (!path || seen.has(path)) {
				skipped();
				continue;
			}
			seen.add(path);
			const query = readPart(source, path, 'querytable', (bytes, part) =>
				readQueryTable(bytes, part, max, table?.fields),
			);
			if (
				!query ||
				!accepted.has(query.id) ||
				(!table && !nameRange(workbook, workbook.sheets.indexOf(sheet), query.name, sheet.name))
			) {
				skipped();
				continue;
			}
			const part = `xl/queryTables/queryTable${seen.size}.xml`;
			const bytes = encoder.encode(query.xml);
			if (bytes.length > MAX_CONNECTION_BYTES) {
				skipped();
				continue;
			}
			const owners = targets.get(sheet) ?? [];
			if (table) {
				const xml = bindTable(projected, table);
				const name = table.table.partName;
				if (!xml || !name) {
					skipped();
					continue;
				}
				parts.set(name, encoder.encode(xml));
				parts.set(
					relationshipsPartFor(name),
					encoder.encode(
						buildRelationshipsXml(
							new Map([
								['rId1', { type: REL.queryTable, target: `/${part}`, mode: 'Internal' as const }],
							]),
						),
					),
				);
				owners.push({ type: REL.table, part: name });
			} else owners.push({ type: REL.queryTable, part });
			targets.set(sheet, owners);
			types.overrides.set(`/${part}`, MIME + 'queryTable+xml');
			parts.set(part, bytes);
			if (query.extra) skipped();
		}
	}
	for (const [sheet, owner] of ranges) add(sheet, owner);
	for (const table of tables) add(table.sheet, table.owner, table);
	for (const [sheet, owners] of targets)
		projectSheet(parts, projected, sheet, (link) => {
			for (const { type, part } of owners) link(type, part);
			return '';
		});
	parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(types)));
}
