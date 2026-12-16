// Where a connection's data lands: the query tables that use it, the sheet and cell range each one
// fills (a table, or the range a hidden defined name holds) and the properties that steer a refresh.
import { parseRange, type CellRange } from '../address';
import { uniqueDefinedName } from '../named-range';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { NS, first, elements, parseXml, relAttr } from '../../xml/index';
import type { Table, Workbook } from '../model';
import { SourceIndex } from '../read/source-index';
import { queryRoot, readConnections } from './connections-read';
import { queryFields, type QueryField } from './query-fields';

export type GrowShrink = 'insertDelete' | 'insertClear' | 'overwriteClear';

/** One query table: where it sits and how Excel refills it. */
export interface QueryTarget {
	/** The query table part. */
	part: string;
	name: string;
	connectionId: number;
	sheet: number;
	/** The cells it fills, header row included when it has one. */
	range: CellRange;
	/** The table the query fills, when it loads into one. */
	table?: Table;
	/** Column order in the loaded sheet, including unbound and calculated fields. */
	fields?: readonly QueryField[];
	/** First row is a header row (`headers`, default true). */
	headers: boolean;
	/** Copy formulas of adjacent columns down (`fillFormulas`). */
	fillFormulas: boolean;
	/** Keep the formatting of the first data row for new rows (`preserveFormatting`, default true). */
	preserveFormatting: boolean;
	growShrink: GrowShrink;
	/** `disableRefresh`: Excel refuses to refresh it. */
	disabled: boolean;
}

const flag = (tag: Element, name: string, fallback: boolean): boolean => {
	const value = tag.getAttribute(name);
	return !tag.hasAttribute(name) ? fallback : value === '1' || value === 'true';
};

/** The sheet part of each workbook sheet, by `sheetId`. */
function sheetPartsById(source: SourceIndex, book: string): Map<number, string> {
	const out = new Map<number, string>();
	const xml = source.text(book) ?? '';
	if (!xml) return out;
	const list = first(parseXml(xml).documentElement, 'sheets', NS.x);
	for (const node of list ? elements(list) : []) {
		const id = Number(node.getAttribute('sheetId'));
		const rid = relAttr(node, 'id');
		const rel = rid ? source.rels(book).get(rid) : undefined;
		const part = rel ? source.target(book, rel) : undefined;
		if (part) out.set(id, part);
	}
	return out;
}

/** The query tables of the workbook that use `connectionId` (all of them when omitted). */
export function queryTargets(workbook: Workbook, connectionId?: number): QueryTarget[] {
	const parts = workbook.source?.parts;
	if (!parts) return [];
	const source = new SourceIndex(parts, workbook.source?.archive);
	const book = source.workbookPart();
	if (!book) return [];
	const byId = sheetPartsById(source, book);
	const disabled = new Set(workbook.dataConnections?.removedIds);
	for (const connection of workbook.dataConnections?.connections ?? readConnections(workbook))
		if (connection.deleted) disabled.add(connection.id);
	const out: QueryTarget[] = [];
	for (const [sheetIndex, sheet] of workbook.sheets.entries()) {
		const sheetPart =
			sheet.partName ?? sheet.preserved.get('source:copiedSheet')?.[0] ?? byId.get(sheet.sheetId);
		if (!sheetPart) continue;
		const owned = (rels: PartRels): { part: string; table?: Table }[] =>
			[...rels].flatMap(([owner, ownerPart]) =>
				[...source.rels(owner).values()]
					.filter((rel) => rel.type === RELATIONSHIP_TYPES.queryTable)
					.map((rel) => source.target(owner, rel))
					.filter((part): part is string => !!part)
					.flatMap((part): { part: string; table?: Table }[] => {
						const table = sheet.tables.find((t) => (t.partName ?? t.copiedFrom) === ownerPart);
						// Removing a table must not redirect its refresh into a same-named range.
						return table ? [{ part, table }] : ownerPart ? [] : [{ part }];
					}),
			);
		const owners: PartRels = new Map([[sheetPart, '']]);
		for (const rel of source.rels(sheetPart).values()) {
			const target =
				rel.type === RELATIONSHIP_TYPES.table ? source.target(sheetPart, rel) : undefined;
			if (target) owners.set(target, target);
		}
		for (const { part, table } of owned(owners)) {
			const query = queryRoot(source, part);
			if (!query || (connectionId !== undefined && query.id !== connectionId)) continue;
			const { root: tag, id, name } = query;
			const range = table ? table.range : nameRange(workbook, sheetIndex, name, sheet.name);
			if (!range) continue;
			const grow = tag.getAttribute('growShrinkType');
			const fields = queryFields(tag, range.end.col - range.start.col + 1, table);
			out.push({
				part,
				name,
				connectionId: id,
				sheet: sheetIndex,
				range,
				...(table ? { table } : {}),
				...(fields ? { fields } : {}),
				headers: table?.headerRow ?? flag(tag, 'headers', true),
				fillFormulas: flag(tag, 'fillFormulas', false),
				preserveFormatting: flag(tag, 'preserveFormatting', true),
				growShrink: grow === 'insertClear' || grow === 'overwriteClear' ? grow : 'insertDelete',
				disabled:
					disabled.has(id) ||
					!fields ||
					flag(tag, 'disableRefresh', false) ||
					(!!grow && !['insertDelete', 'insertClear', 'overwriteClear'].includes(grow)),
			});
		}
	}
	return out;
}

type PartRels = Map<string, string>;

/** The range of the hidden name Excel keeps for a query table (named like the query table). */
export function nameRange(
	workbook: Workbook,
	sheet: number,
	queryName: string,
	sheetName: string,
): CellRange | undefined {
	const wanted = queryRangeName(workbook, sheet, queryName);
	const match = wanted
		? /^=?(?:'((?:[^']|'')+)'|([^'!]+))!(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$/i.exec(
				wanted.formula,
			)
		: null;
	if (!match) return undefined;
	const refSheet = (match[1] ?? match[2] ?? '').replace(/''/g, "'");
	if (refSheet.toLowerCase() !== sheetName.toLowerCase()) return undefined;
	return parseRange((match[3] ?? '').replace(/\$/g, ''));
}

export function queryRangeName(workbook: Workbook, sheet: number, queryName: string) {
	return uniqueDefinedName(workbook.definedNames, sheet, queryName);
}
