// Reads the data connections of a package (`xl/connections.xml`) and the query tables that use
// them. Power Query queries are listed by name only: their M script is carried untouched and runs
// only in Excel.
import { NS, children, elements, first, parseReadOnlyXml, parseXml } from '../../xml/index';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import type { ConnectionKind, DataConnection, Workbook } from '../model';
import { SourceIndex } from '../read/source-index';
import { boolAttr, numAttr, xAtt } from '../read/xml-util';

export const MAX_CONNECTIONS = 2_000;
export const MAX_CONNECTION_BYTES = 16 * 1024 * 1024;

const KINDS: Record<number, ConnectionKind> = {
	1: 'odbc',
	2: 'dao',
	3: 'web',
	4: 'web',
	5: 'oledb',
	6: 'text',
	7: 'ado',
	8: 'dsp',
	100: 'database',
};

/** A `key=value;` setting of an OLE DB connection string, case-insensitive. */
function setting(connection: string, key: string): string | undefined {
	const match = new RegExp(`(?:^|;)\\s*${key}\\s*=\\s*("[^"]*"|[^;]*)`, 'i').exec(connection);
	return match?.[1]?.replace(/^"|"$/g, '');
}

// Per package; a clone of the workbook simply reads again.
const memo = new WeakMap<object, readonly DataConnection[]>();

export function isQueryPart(source: SourceIndex, part: string): boolean {
	return (
		/^xl\/queryTables\/[^/]+\.xml$/i.test(part) ||
		source.contentType(part)?.toLowerCase() ===
			'application/vnd.openxmlformats-officedocument.spreadsheetml.querytable+xml'
	);
}

export function queryRoot(source: SourceIndex, part: string) {
	const xml = source.text(part);
	if (!xml) return;
	const root = parseReadOnlyXml(xml, { label: 'XLSX query table' }).documentElement;
	if (root.localName !== 'queryTable' || root.namespaceURI !== NS.x) return;
	const id = numAttr(root, 'connectionId');
	if (id === undefined || !Number.isSafeInteger(id) || id <= 0) return;
	return { xml, root, id, name: xAtt(root, 'name') || part };
}

/** The query tables of the package, keyed by the id of the connection they use. */
function queryTablesByConnection(source: SourceIndex): Map<number, string[]> {
	const out = new Map<number, string[]>();
	for (const part of source.parts.keys()) {
		if (!isQueryPart(source, part)) continue;
		const query = queryRoot(source, part);
		if (!query) continue;
		const list = out.get(query.id) ?? [];
		list.push(query.name);
		out.set(query.id, list);
	}
	return out;
}

/** Consumers that cannot be left with a deleted connection. A query-backed
 * table can still use Excel's normal deleted-connection marker. */
function protectedConnections(source: SourceIndex): Set<number> {
	const out = new Set<number>();
	const remember = (id: number | undefined) => {
		if (id !== undefined) out.add(id);
	};
	for (const part of source.parts.keys()) {
		const type = source.contentType(part)?.toLowerCase() ?? '';
		if (
			!/^xl\/(?:pivotCache\/pivotCacheDefinition[^/]*|tables\/[^/]+|xmlMaps)\.xml$/i.test(part) &&
			!/^application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.(?:pivotcachedefinition|table|tablesinglecells|xmlmaps)\+xml$/.test(
				type,
			)
		)
			continue;
		const xml = source.text(part);
		if (!xml) continue;
		const root = parseReadOnlyXml(xml).documentElement;
		if (root.namespaceURI !== NS.x) continue;
		if (root.localName === 'pivotCacheDefinition')
			remember(numAttr(first(root, 'cacheSource', NS.x), 'connectionId'));
		if (root.localName === 'MapInfo') {
			for (const map of children(root, 'Map', NS.x))
				remember(numAttr(first(map, 'DataBinding', NS.x), 'ConnectionID'));
		}
		if (root.localName === 'singleXmlCells')
			for (const cell of children(root, 'singleXmlCell', NS.x))
				remember(numAttr(cell, 'connectionId'));
		if (root.localName === 'table') {
			const id = numAttr(root, 'connectionId');
			if (id === undefined) continue;
			const query = source.targetOfType(part, RELATIONSHIP_TYPES.queryTable);
			if (!query || queryRoot(source, query)?.id !== id) remember(id);
		}
	}
	return out;
}

/** The connections of the loaded package, ignoring edits (see {@link connectionsOf}). */
export function readConnections(workbook: Workbook): readonly DataConnection[] {
	const parts = workbook.source?.parts;
	if (!parts) return [];
	const known = memo.get(parts);
	if (known) return known;
	const source = new SourceIndex(parts, workbook.source?.archive);
	const book = source.workbookPart();
	const part = book ? source.targetOfType(book, RELATIONSHIP_TYPES.connections) : undefined;
	const list: DataConnection[] = [];
	const xml =
		part && (source.byteLength(part) ?? 0) <= MAX_CONNECTION_BYTES ? source.text(part) : '';
	if (xml) {
		try {
			const users = queryTablesByConnection(source);
			const protectedIds = protectedConnections(source);
			const root = parseXml(xml, { label: 'XLSX connections' }).documentElement;
			if (root.namespaceURI !== NS.x || root.localName !== 'connections') return [];
			const ids = new Set<number>();
			for (const item of elements(root)) {
				if (item.localName !== 'connection' || item.namespaceURI !== root.namespaceURI) continue;
				const id = numAttr(item, 'id');
				if (
					id === undefined ||
					!Number.isSafeInteger(id) ||
					id <= 0 ||
					ids.has(id) ||
					list.length >= MAX_CONNECTIONS
				) {
					list.length = 0;
					break;
				}
				ids.add(id);
				const type = numAttr(item, 'type') ?? 0;
				const name = xAtt(item, 'name') ?? `Connection${id}`;
				const db = elements(item).find((e) => e.localName === 'dbPr');
				const text = elements(item).find((e) => e.localName === 'textPr');
				const web = elements(item).find((e) => e.localName === 'webPr');
				const string = xAtt(db, 'connection') ?? '';
				const powerQuery = /Microsoft\.Mashup\.OleDb/i.test(string);
				const connection: DataConnection = {
					id,
					name,
					kind: KINDS[type] ?? 'unknown',
					type,
					refreshOnLoad: boolAttr(item, 'refreshOnLoad', false),
					background: boolAttr(item, 'background', false),
					queryTables: users.get(id) ?? [],
				};
				const description = xAtt(item, 'description');
				if (description) connection.description = description;
				if (powerQuery) {
					connection.powerQuery = true;
					const query = setting(string, 'Location');
					if (query) connection.queryName = query;
				}
				const src = xAtt(text, 'sourceFile') ?? xAtt(web, 'url') ?? setting(string, 'Data Source');
				if (src && src !== '$Workbook$') connection.source = src;
				const interval = numAttr(item, 'interval');
				if (interval && interval > 0) connection.interval = interval;
				if (boolAttr(item, 'deleted', false)) connection.deleted = true;
				if (protectedIds.has(id) || type === 102 || name === 'ThisWorkbookDataModel')
					connection.usedElsewhere = true;
				list.push(connection);
			}
		} catch {
			// An unreadable connections part lists nothing; the part is carried unchanged.
			list.length = 0;
		}
	}
	memo.set(parts, list);
	return list;
}

/** The connections as they stand, deleted ones left out. */
export const connectionsOf = (workbook: Workbook): readonly DataConnection[] =>
	(workbook.dataConnections?.connections ?? readConnections(workbook)).filter((c) => !c.deleted);
