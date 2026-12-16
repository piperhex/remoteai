import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { NS, buildXml, elements, parseXml } from '../../xml/index';
import { queryRoot } from '../links/connections-read';
import { patchQuerySettings } from '../links/connections-write';
import { relativePartTarget as relativeTarget } from '../../opc/clone-part-graph';
import { RelationshipSet } from './package-writer';
import type { SaveContext } from './sheet-parts';

/** Revision ids belong to the source table, filter, columns and query. They are
 * optional on newly authored parts. Named sheet views get their new filter uid
 * separately when the filter is written. Keep the column and query field ids. */
export function dropSourceRevisionIds(root: Element): void {
	const pending = [root];
	while (pending.length) {
		const node = pending.pop()!;
		for (const attr of Array.from(node.attributes)) {
			if (attr.localName !== 'uid' || !attr.namespaceURI) continue;
			if (
				attr.namespaceURI === NS.xr ||
				/^http:\/\/schemas\.microsoft\.com\/office\/spreadsheetml\/\d{4}\/revision\d+$/.test(
					attr.namespaceURI,
				)
			)
				node.removeAttributeNS(attr.namespaceURI, 'uid');
		}
		for (const child of elements(node)) {
			if (child.namespaceURI === NS.x && child.localName !== 'extLst') pending.push(child);
		}
	}
}

/** QueryTable parts are owned by one worksheet or ListObject. The duplicate
 * shares the workbook connection, but gets its own saved refresh settings. */
export function copyQueries(
	ctx: SaveContext,
	from: string,
	to: string,
	sheetRels?: RelationshipSet,
): void {
	const { writer, source } = ctx;
	if (!source) return;
	const rels = sheetRels ?? new RelationshipSet();
	for (const [id, rel] of source.rels(from)) {
		if (rel.type !== RELATIONSHIP_TYPES.queryTable) {
			if (sheetRels) continue;
			const target = source.target(from, rel);
			if (!target) {
				rels.keep(id, rel);
				continue;
			}
			writer.carry(target);
			rels.keep(id, { ...rel, target: relativeTarget(to, target) });
			continue;
		}
		const target = source.target(from, rel);
		const query = target && queryRoot(source, target);
		if (!target || !query)
			throw new Error(
				'The query table is missing or cannot be copied. Keep the original workbook.',
			);
		const path = writer.uniqueName((n) => `xl/queryTables/queryTable${n}.xml`, ctx.reserved);
		const connection = ctx.workbook.dataConnections?.connections.find((c) => c.id === query.id);
		const xml = connection ? patchQuerySettings(query.xml, connection) : query.xml;
		const doc = parseXml(xml, { label: 'XLSX query table' });
		dropSourceRevisionIds(doc.documentElement);
		writer.carry(target, path);
		writer.add(
			path,
			buildXml(doc),
			source.contentType(target) ??
				'application/vnd.openxmlformats-officedocument.spreadsheetml.queryTable+xml',
		);
		if (sheetRels) rels.add(rel.type, relativeTarget(to, path));
		else rels.keep(id, { ...rel, target: relativeTarget(to, path) });
	}
	if (!sheetRels) writer.rels(to, rels);
}
