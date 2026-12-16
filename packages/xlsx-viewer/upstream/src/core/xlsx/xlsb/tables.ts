import { buildContentTypesXml, parseContentTypes } from '../../opc/content-types';
import { rangesIntersect } from '../address';
import type {
	AutoFilter,
	DifferentialStyle,
	Font,
	Table,
	TableColumn,
	Workbook,
	Worksheet,
} from '../model';
import { stripFuturePrefixes } from '../read/formula-text';
import { CONTENT_TYPES } from '../read/package';
import { parseTable } from '../read/tables';
import { tableXml } from '../write/tables';
import { StyleWriter } from '../write/styles';
import { xstring } from '../write/xml-out';
import { BinaryTableMetadata } from './table-metadata';
import { attachStyles } from './project-styles';
import { FilterReader } from './filters';
import { decodeFormula, type FormulaContext } from './formula';
import { RT } from './ids';
import { Cursor, onGrid, readRecords, XlsbError } from './records';
import { toRange } from './sheet-props';

const totals = [
	'none',
	'average',
	'count',
	'countNums',
	'max',
	'min',
	'sum',
	'stdDev',
	'var',
	'custom',
] as const;

function header(
	cursor: Cursor,
	metadata: BinaryTableMetadata,
	unsupported: Set<string>,
): Table | undefined {
	const bounds = cursor.rfx();
	const type = cursor.u32();
	if (!onGrid(bounds) || (type !== 0 && type !== 2 && type !== 3)) return undefined;
	metadata.query = type === 3;
	if (type === 2) unsupported.add('table XML mappings');
	const id = cursor.u32();
	const headers = cursor.u32();
	const totalRows = cursor.u32();
	const flags = cursor.u32();
	if (
		!id ||
		id === 0xffffffff ||
		headers > 1 ||
		totalRows > 1 ||
		flags & 2 ||
		bounds.r2 - bounds.r1 + 1 <= headers + totalRows
	)
		return undefined;
	const attrs = metadata.table;
	if (flags & 1 && !totalRows) attrs.text.set('totalsRowShown', '1');
	if (flags & 4) attrs.text.set('insertRow', '1');
	if (flags & 8) attrs.text.set('insertRowShift', '1');
	if (flags & 16) attrs.text.set('published', '1');
	attrs.readFormats(cursor, 6);
	if (cursor.u32()) unsupported.add('table connections');
	const name = cursor.nullableWide();
	const displayName = cursor.nullableWide();
	if (!displayName || displayName.length > 255 || (name?.length ?? 0) > 255) return undefined;
	const comment = cursor.nullableWide();
	if (comment) attrs.text.set('comment', xstring(comment));
	attrs.readStyles(cursor);
	return {
		id,
		name: name || displayName,
		displayName,
		range: toRange(bounds),
		headerRow: !!headers,
		totalsRow: !!totalRows,
		columns: [],
	};
}

function columnHeader(cursor: Cursor, metadata: BinaryTableMetadata): TableColumn | undefined {
	const sourceId = cursor.u32();
	const fn = totals[cursor.u32()];
	if (!sourceId || !fn) return undefined;
	const attrs = metadata.column(sourceId);
	attrs.readFormats(cursor, 3);
	const field = cursor.u32();
	if (field) metadata.queryFields.set(sourceId, field);
	const identifier = cursor.nullableWide();
	const name = cursor.nullableWide() || identifier;
	if (!name || name.length > 255) return undefined;
	const label = cursor.nullableWide();
	if (identifier && identifier !== name) attrs.text.set('uniqueName', xstring(identifier));
	attrs.readStyles(cursor);
	const column: TableColumn = { name, sourceId };
	if (fn !== 'none') column.totalsRowFunction = fn;
	if (label !== undefined) column.totalsRowLabel = label;
	return column;
}

/** Only a structurally complete table can take ownership of a worksheet range. */
function readTable(
	bytes: Uint8Array,
	path: string,
	max: number,
	context: FormulaContext,
	unsupported: Set<string>,
	dxfs: readonly (DifferentialStyle | undefined)[],
) {
	let table: Table | undefined;
	const metadata = new BinaryTableMetadata();
	let column: TableColumn | undefined;
	let filter: AutoFilter | null = null;
	let reader: FilterReader | undefined;
	let state: 'start' | 'header' | 'columns' | 'styles' | 'done' = 'start';
	const ids = new Set<number>();
	const names = new Set<string>();
	const formulas: (() => void)[] = [];
	for (const { type, data } of readRecords(bytes, path, max)) {
		const cursor = new Cursor(data, path);
		if (type === RT.frtBegin || type === RT.frtEnd || type === RT.uid) continue;
		if (reader) {
			if (type === RT.endAFilter) {
				if (!reader.complete || cursor.remaining) unsupported.add('table filter criteria');
				reader = undefined;
			} else if (!reader.read(type, cursor)) unsupported.add('table filter criteria');
			continue;
		}
		if (type === RT.beginList && state === 'start') {
			table = header(cursor, metadata, unsupported);
			if (!table || cursor.remaining) return undefined;
			state = 'header';
			continue;
		}
		if (!table || state === 'done') return undefined;
		const { start, end } = table.range;
		const width = end.col - start.col + 1;
		switch (type) {
			case RT.beginAFilter: {
				const r = cursor.rfx();
				if (
					state !== 'header' ||
					filter ||
					!table.headerRow ||
					r.c1 !== start.col ||
					r.c2 !== end.col ||
					r.r1 !== start.row ||
					r.r2 !== end.row - Number(table.totalsRow)
				)
					return undefined;
				filter = { range: toRange(r) };
				reader = new FilterReader(filter, dxfs);
				break;
			}
			case RT.beginListCols:
				if (state !== 'header' || cursor.u32() !== width) return undefined;
				state = 'columns';
				break;
			case RT.beginListCol: {
				if (state !== 'columns' || column || table.columns.length >= width) return undefined;
				column = columnHeader(cursor, metadata);
				if (!column?.sourceId || ids.has(column.sourceId)) return undefined;
				const name = column.name.toLowerCase();
				if (names.has(name)) return undefined;
				names.add(name);
				ids.add(column.sourceId);
				break;
			}
			case RT.listCCFmla: {
				if (!column) return undefined;
				const flags = cursor.u8();
				const tokens = cursor.bytes(cursor.u32());
				const extra = cursor.bytes(cursor.u32());
				const target = column;
				const base = {
					row: start.row + Number(table.headerRow),
					col: start.col + table.columns.length,
				};
				formulas.push(() => {
					const formula = flags & 2 ? undefined : decodeFormula(tokens, extra, context, base);
					if (formula) target.calculatedColumnFormula = stripFuturePrefixes(formula);
					else unsupported.add('calculated table column formulas');
				});
				break;
			}
			case RT.listTrFmla:
				// The worksheet has the formula and cached value. Never replace
				// them from the redundant total row formula in the table part.
				if (!column) return undefined;
				continue;
			case RT.endListCol:
				if (!column) return undefined;
				table.columns.push(column);
				column = undefined;
				break;
			case RT.endListCols:
				if (state !== 'columns' || column || table.columns.length !== width) return undefined;
				state = 'styles';
				break;
			case RT.tableStyleClient: {
				const flags = cursor.u16();
				const style = cursor.nullableWide();
				if (style) table.styleName = style;
				table.showFirstColumn = !!(flags & 1);
				table.showLastColumn = !!(flags & 2);
				table.showRowStripes = !!(flags & 4);
				table.showColumnStripes = !!(flags & 8);
				break;
			}
			case RT.endList:
				if (state !== 'styles') return undefined;
				state = 'done';
				break;
			default:
				unsupported.add('additional table settings');
				continue;
		}
		if (cursor.remaining) return undefined;
	}
	return state === 'done' && table ? { table, filter, formulas, metadata } : undefined;
}

export class BinaryTables {
	constructor(private readonly dxfs: readonly (DifferentialStyle | undefined)[] = []) {}

	readonly queries: {
		sheet: Worksheet;
		table: Table;
		owner: string;
		fields: ReadonlyMap<number, number>;
	}[] = [];
	private readonly byId = new Map<number, { table: Table; owner: string }>();
	private readonly names = new Set<string>();
	private readonly pending: {
		metadata: BinaryTableMetadata;
		table: Table;
		sheet: Worksheet;
		filter: AutoFilter | null;
		formulas: (() => void)[];
		unsupported: Set<string>;
	}[] = [];

	find(id: number, owner: string | undefined): Table | undefined {
		const entry = this.byId.get(id);
		return entry && entry.owner === owner ? entry.table : undefined;
	}

	add(
		sheet: Worksheet,
		bytes: Uint8Array,
		path: string,
		max: number,
		context: FormulaContext,
		unsupported: Set<string>,
	): boolean {
		let result;
		try {
			result = readTable(bytes, path, max, context, unsupported, this.dxfs);
		} catch (error) {
			if (error instanceof XlsbError) return false;
			throw error;
		}
		if (!result) return false;
		const { table } = result;
		const key = table.displayName.toLowerCase();
		if (
			this.byId.has(table.id) ||
			this.names.has(key) ||
			sheet.tables.some((other) => rangesIntersect(other.range, table.range)) ||
			sheet.merges.some((merge) => rangesIntersect(merge, table.range))
		)
			return false;
		this.byId.set(table.id, { table, owner: sheet.name });
		this.names.add(key);
		if (result.metadata.query)
			this.queries.push({ sheet, table, owner: path, fields: result.metadata.queryFields });
		this.pending.push({ ...result, sheet, unsupported });
		sheet.tables.push(table);
		return true;
	}

	attach(workbook: Workbook, guideFonts?: readonly Font[]): void {
		if (!this.pending.length && !guideFonts) return;
		workbook.source ??= { parts: new Map() };
		const { parts } = workbook.source;
		const content = parts.get('[Content_Types].xml');
		const types = parseContentTypes(content && new TextDecoder().decode(content));
		const encoder = new TextEncoder();
		let styles = guideFonts ? new StyleWriter(workbook, undefined, guideFonts) : undefined;
		for (const { table, sheet, filter, formulas, unsupported, metadata } of this.pending) {
			for (const resolve of formulas) resolve();
			const row = sheet.rows.get(table.range.end.row);
			table.columns.forEach((column, offset) => {
				if (
					column.totalsRowFunction === 'custom' &&
					(!table.totalsRow || !row?.get(table.range.start.col + offset)?.formula)
				) {
					delete column.totalsRowFunction;
					unsupported.add('custom table totals');
				}
			});
			// The XML source keeps criteria outside the editable value-list model.
			const path = `xl/tables/table${table.id}.xml`;
			const names = table.columns.map((col) => col.name);
			if (!metadata.query && metadata.queryFields.size) unsupported.add('table query connections');
			if (metadata.needsStyles || filter?.columns?.some((column) => column.color))
				styles ??= new StyleWriter(workbook, undefined);
			const base = tableXml(table, table.id, names, styles, { sheet, filter });
			const xml = metadata.apply(base, styles, this.dxfs, unsupported);
			Object.assign(table, parseTable(xml, path));
			parts.set(path, encoder.encode(xml));
			types.overrides.set(`/${path}`, CONTENT_TYPES.table);
		}
		if (styles) attachStyles(parts, types, styles.xml());
		parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(types)));
		this.pending.length = 0;
	}
}
