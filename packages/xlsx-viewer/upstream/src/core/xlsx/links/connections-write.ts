// Saving edited connections: the `connection` elements of `xl/connections.xml` are patched in
// place (everything the model does not own, including `dbPr`, `textPr` and Power Query commands,
// stays byte for byte) and the query tables that use an edited connection follow it.
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { elements, NS, parseReadOnlyXml } from '../../xml/index';
import { xmlTagAttributes, xmlTagSpans } from '../../xml/tags';
import { isQueryPart, queryRoot } from './connections-read';
import type { DataConnection, Workbook } from '../model';
import type { SourceIndex } from '../read/source-index';
import type { PackageWriter } from '../write/package-writer';
import { escapeAttr, xstring } from '../write/xml-out';

type AttrValue = string | undefined;

/** Consume each whole quoted value before looking for another attribute.
 * A command or a description can itself contain text like background="1". */
function patchTag(tag: string, values: Record<string, AttrValue>): string {
	const selfClosing = tag.endsWith('/>');
	const body = tag.slice(0, selfClosing ? -2 : -1);
	const start = body.search(/[\t\n\r ]/);
	let kept = start < 0 ? body : body.slice(0, start);
	if (start >= 0) {
		const attributes = body.slice(start);
		let last = 0;
		const parsed = xmlTagAttributes(attributes, (name, _from, end) => {
			if (!Object.hasOwn(values, name)) kept += attributes.slice(last, end);
			last = end;
		});
		if (!parsed) throw new Error('The connection does not exist.');
	}
	const added = Object.entries(values)
		.filter((entry): entry is [string, string] => entry[1] !== undefined)
		.map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
		.join('');
	return `${kept}${added}${selfClosing ? '/>' : '>'}`;
}

const attrsOf = (c: DataConnection): Record<string, AttrValue> => ({
	name: xstring(c.name),
	description: xstring(c.description),
	interval: c.interval === undefined ? undefined : String(c.interval),
	refreshOnLoad: c.refreshOnLoad ? '1' : undefined,
	background: c.background ? '1' : undefined,
	deleted: c.deleted ? '1' : undefined,
});

/** `connections.xml` with the edits applied; `empty` when no connection element is left. */
export function patchConnectionsXml(
	xml: string,
	workbook: Workbook,
): { xml: string; empty: boolean } {
	const state = workbook.dataConnections;
	if (!state) return { xml, empty: false };
	const byId = new Map(state.connections.map((c) => [c.id, c]));
	const removed = new Set(state.removedIds);
	const root = parseReadOnlyXml(xml).documentElement;
	if (root.localName !== 'connections' || root.namespaceURI !== NS.x)
		throw new Error('The connection does not exist.');
	const children = elements(root);
	const seen = new Set<number>();
	const expected = new Set([
		...state.removedIds,
		...state.connections.filter((c) => c.changed).map((c) => c.id),
	]);
	let kept = 0;
	let depth = 0;
	let child = 0;
	let copied = 0;
	let removing = false;
	let out = '';
	for (const { tag, start, end } of xmlTagSpans(xml)) {
		if (tag.closing) {
			depth--;
			if (depth === 1 && removing) {
				copied = end;
				removing = false;
			}
			continue;
		}
		const direct = depth === 1;
		if (!tag.selfClosing) depth++;
		if (!direct) continue;
		const node = children[child++];
		if (!node || node.tagName !== tag.name) throw new Error('The connection does not exist.');
		if (node.localName !== 'connection' || node.namespaceURI !== root.namespaceURI) continue;
		const id = Number(node.getAttribute('id'));
		if (expected.has(id) && seen.has(id)) throw new Error('The connection does not exist.');
		seen.add(id);
		if (removed.has(id)) {
			out += xml.slice(copied, start);
			copied = end;
			removing = !tag.selfClosing;
			continue;
		}
		kept++;
		const connection = byId.get(id);
		if (!connection?.changed) continue;
		const values = attrsOf(connection);
		const patch = connection.editedFields
			? Object.fromEntries(connection.editedFields.map((key) => [key, values[key]]))
			: values;
		out += xml.slice(copied, start) + patchTag(xml.slice(start, end), patch);
		copied = end;
	}
	if (removing || child !== children.length || [...expected].some((id) => !seen.has(id)))
		throw new Error('The connection does not exist.');
	return { xml: out + xml.slice(copied), empty: kept === 0 && removed.size > 0 };
}

/** What the save does about the connections part. */
export interface ConnectionsPlan {
	part: string;
	xml: string;
	/** Every connection was removed: the part and its relationship are left out. */
	empty: boolean;
}

export function planConnections(
	workbook: Workbook,
	source: SourceIndex | undefined,
	bookPart: string | undefined,
): ConnectionsPlan | undefined {
	if (!workbook.dataConnections || !source || !bookPart) return undefined;
	const part = source.targetOfType(bookPart, RELATIONSHIP_TYPES.connections);
	const xml = part ? source.text(part) : undefined;
	if (!part || xml === undefined) throw new Error('The connection does not exist.');
	const plan = patchConnectionsXml(xml, workbook);
	if (plan.empty && source.rels(part).size)
		throw new Error(
			'Another part of this workbook depends on this connection. Keep its name and connection settings.',
		);
	return { part, ...plan };
}

/** Both the original and any copies of a query follow the same connection changes. */
export function patchQuerySettings(xml: string, connection: DataConnection): string {
	const span = xmlTagSpans(xml).next().value;
	if (!span || !connection.changed) return xml;
	const fields = connection.editedFields;
	const values: Record<string, AttrValue> = {};
	if (connection.deleted || !fields || fields.includes('refreshOnLoad'))
		values.refreshOnLoad = connection.refreshOnLoad && !connection.deleted ? '1' : undefined;
	if (!fields || fields.includes('background'))
		values.backgroundRefresh = connection.background ? undefined : '0';
	if (connection.deleted) values.disableRefresh = '1';
	if (!Object.keys(values).length) return xml;
	const next = patchTag(xml.slice(span.start, span.end), values);
	return xml.slice(0, span.start) + next + xml.slice(span.end);
}

/** Rewrites the query tables of edited connections (`refreshOnLoad`, `backgroundRefresh`). */
export function writeQueryTables(
	writer: PackageWriter,
	workbook: Workbook,
	source: SourceIndex | undefined,
): void {
	const changed = new Map(
		(workbook.dataConnections?.connections ?? []).filter((c) => c.changed).map((c) => [c.id, c]),
	);
	if (!source || !changed.size) return;
	for (const part of source.parts.keys()) {
		if (!writer.has(part) || !isQueryPart(source, part)) continue;
		const query = queryRoot(source, part);
		if (!query) continue;
		const { xml, id } = query;
		const connection = changed.get(id);
		if (!connection) continue;
		const updated = patchQuerySettings(xml, connection);
		if (updated !== xml) writer.add(part, updated, source.contentType(part));
	}
}
