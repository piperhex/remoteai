// [MS-XLSB] 2.2.5.3. Map a worksheet PivotTable view onto the same axes,
// measures and filters used by SpreadsheetML and by the editor.
import type {
	CellValue,
	PivotCaptionOverrides,
	PivotDisplayOptions,
	PivotTable,
	PivotValueField,
} from '../model';
import { pivotCaption } from '../pivot/data';
import { PIVOT_SUBTOTAL_ORDER } from '../pivot/subtotals';
import { builtinFormat } from '../read/builtin-formats';
import { RT } from './ids';
import { type BinaryCache, type CacheField, requirePivot } from './pivot-cache';
import { Cursor, onGrid, type XlsbRecord } from './records';
import { toRange } from './sheet-props';
import { readViewFilters } from './pivot-filters';

type Formats = ReadonlyMap<number, string> | undefined;

function formatCode(id: number, formats: Formats) {
	if (!id || id === 0xffffffff) return undefined;
	const code = formats?.get(id) ?? builtinFormat(id);
	requirePivot(code);
	return code;
}

function measure(cursor: Cursor, cache: BinaryCache, formats: Formats): PivotValueField {
	const field = cache.fields[cursor.u32()]?.name;
	const aggregate = PIVOT_SUBTOTAL_ORDER[cursor.u32()];
	requirePivot(field && aggregate && cursor.u32() === 0);
	cursor.skip(8);
	const numberFormat = formatCode(cursor.u32(), formats);
	const caption = cursor.u8() ? cursor.wide() : pivotCaption(aggregate, field);
	return { field, aggregate, caption, ...(numberFormat ? { numberFormat } : {}) };
}

interface ViewField {
	cache: CacheField;
	items: CellValue[];
	hidden: CellValue[];
	totals: number;
	layout: 'compact' | 'outline' | 'tabular';
	blank: boolean;
	top: boolean;
	advanced: boolean;
}

function viewField(cursor: Cursor, cache: CacheField): ViewField {
	cursor.skip(1);
	const totals = cursor.u16();
	const flags = cursor.u8();
	cursor.skip(4);
	const options = cursor.u32();
	// AutoShow has separate ranking rules. Explicit filters are read after the axes.
	requirePivot(!(flags & 0x60) && !(options & 0x4000));
	return {
		cache,
		totals,
		items: [],
		hidden: [],
		layout: !(options & 64) ? 'tabular' : flags & 16 ? 'compact' : 'outline',
		blank: !!(options & 128),
		top: !!(options & 256),
		advanced: !!(options & 0x20000),
	};
}

function axis(cursor: Cursor) {
	const count = cursor.u32();
	requirePivot(count <= 65 && cursor.remaining === count * 4);
	return Array.from({ length: count }, () => cursor.i32());
}

function reportFields(indices: number[], fields: ViewField[]) {
	return indices
		.filter((index) => index !== -2)
		.map((index) => {
			const field = fields[index];
			requirePivot(field);
			return field;
		});
}

function axes(pivot: PivotTable, rows: ViewField[], columns: ViewField[]) {
	const outer = rows[0]!;
	pivot.layout = outer.layout;
	pivot.subtotalPosition = outer.top ? 'top' : 'bottom';
	if (rows[1]) pivot.secondRowField = rows[1].cache.name;
	if (rows.length > 2) pivot.moreRowFields = rows.slice(2).map((f) => f.cache.name);
	if (columns[0]) pivot.columnField = columns[0].cache.name;
	if (columns.length > 1) pivot.moreColumnFields = columns.slice(1).map((f) => f.cache.name);
	requirePivot(rows.every((f) => f.layout === outer.layout && f.blank === outer.blank));
	if (outer.blank) {
		requirePivot(pivot.valuesAxis !== 'rows');
		pivot.display!.blankRows = true;
	}
	for (const field of [...rows, ...columns]) {
		if (field.totals & 1) continue;
		const functions = PIVOT_SUBTOTAL_ORDER.filter((_, i) => field.totals & (2 << i));
		if (field === outer && !functions.length) pivot.subtotals = false;
		else (pivot.fieldSubtotals ??= []).push({ field: field.cache.name, functions });
	}
}

export function readBinaryView(
	records: XlsbRecord[],
	part: string,
	getCache: (id: number) => BinaryCache,
	formats: Formats,
	date1904: boolean,
	reserve: (cells: number) => void,
): PivotTable {
	const header = records[0];
	requirePivot(header?.type === RT.beginSxView && records.at(-1)?.type === RT.endSxView);
	const view = new Cursor(header.data, part);
	const flags = view.u32();
	const options = view.u32();
	view.skip(20);
	const cacheId = view.u32();
	const name = view.wide();
	requirePivot(name.trim());
	const captions: PivotCaptionOverrides = {};
	if (options & (1 << 19)) captions.values = view.wide();
	if (options & (1 << 20)) captions.grandTotal = view.wide();
	const display: PivotDisplayOptions = {
		showHeaders: !(flags & 0x80000000),
		showDrill: !(flags & 0x100000),
		rowGrandTotals: !!(options & 0x4000),
		colGrandTotals: !!(options & 0x2000),
	};
	const cache = getCache(cacheId);
	const measures: PivotValueField[] = [];
	const fields: ViewField[] = [];
	const itemNames: NonNullable<PivotTable['itemNames']> = [];
	let active: ViewField | undefined;
	let rowIds: number[] = [];
	let colIds: number[] = [];
	let location: PivotTable['location'] | undefined;
	let pageFilter: PivotTable['pageFilter'];
	for (const { type, data } of records) {
		const cursor = new Cursor(data, part);
		switch (type) {
			case RT.beginSxLocation: {
				const range = cursor.rfx();
				requirePivot(!location && onGrid(range));
				location = toRange(range);
				break;
			}
			case RT.beginSxvd: {
				const entry = cache.fields[fields.length];
				requirePivot(!active && entry);
				active = viewField(cursor, entry);
				fields.push(active);
				break;
			}
			case RT.endSxvd:
				active = undefined;
				break;
			case RT.beginSxvi: {
				if (cursor.u8() !== 0) break; // Subtotal items follow the data items.
				const itemFlags = cursor.u16();
				requirePivot(active && !(itemFlags & 6));
				const item = active.cache.items[cursor.u32()];
				requirePivot(item !== undefined);
				active.items.push(item);
				if (itemFlags & 1) active.hidden.push(item);
				if (itemFlags & 16) itemNames.push({ field: active.cache.name, item, name: cursor.wide() });
				break;
			}
			case RT.beginIsxvdRws:
				rowIds = axis(cursor);
				break;
			case RT.beginIsxvdCols:
				colIds = axis(cursor);
				break;
			case RT.beginSxdi:
				requirePivot(measures.length < 16);
				measures.push(measure(cursor, cache, formats));
				break;
			case RT.beginSxpi: {
				const page = fields[cursor.u32()];
				const index = cursor.u32();
				requirePivot(page && !pageFilter);
				pageFilter = { field: page.cache.name };
				if (index !== 0x1000fe) {
					const item = page.items[index];
					requirePivot(item !== undefined);
					pageFilter.item = item;
				}
				break;
			}
			case RT.tableStyleClient: {
				const style = cursor.u16();
				display.style = {
					name: cursor.nullableWide() ?? '',
					showRowHeaders: !!(style & 16),
					showColHeaders: !!(style & 32),
					showRowStripes: !!(style & 4),
					showColStripes: !!(style & 8),
				};
				break;
			}
		}
	}
	const rows = reportFields(rowIds, fields);
	const columns = reportFields(colIds, fields);
	const first = measures[0];
	const outer = rows[0];
	requirePivot(location && outer && first && fields.length === cache.fields.length);
	const valuesAt = rowIds.indexOf(-2);
	const all = [...rowIds, ...colIds];
	requirePivot(
		new Set(all).size === all.length &&
			all.includes(-2) === measures.length > 1 &&
			(!colIds.includes(-2) || colIds.at(-1) === -2),
	);
	if (pageFilter) {
		requirePivot(location.start.row >= 2);
		location.start.row -= 2;
	}
	reserve(
		(location.end.row - location.start.row + 1) * (location.end.col - location.start.col + 1),
	);
	const pivot: PivotTable = {
		name,
		cacheId,
		location,
		display,
		captions,
		date1904,
		source: cache.source,
		...(cache.slicerCacheId ? { slicerCacheId: cache.slicerCacheId } : {}),
		fields: cache.fields.map((field) => field.name),
		records: cache.records,
		rowField: outer.cache.name,
		valueField: first.field,
		aggregate: first.aggregate,
		valueCaption: first.caption,
	};
	if (first.numberFormat) pivot.valueNumberFormat = first.numberFormat;
	if (measures.length > 1) pivot.additionalValues = measures.slice(1);
	if (valuesAt >= 0) {
		pivot.valuesAxis = 'rows';
		pivot.valuesPosition = valuesAt;
	}
	axes(pivot, rows, columns);
	if (pageFilter) pivot.pageFilter = pageFilter;
	if (itemNames.length) pivot.itemNames = itemNames;
	for (const [index, { cache: entry, hidden }] of fields.entries()) {
		const field = entry.name;
		if (hidden.length) (pivot.itemFilters ??= []).push({ field, hidden });
		if (!(entry.flags & 4)) continue;
		requirePivot(
			(entry.flags & 0x4c) === 4 &&
				cache.records.length &&
				cache.records.every((row) => typeof row[index] === 'number'),
		);
		(pivot.dateFields ??= []).push(field);
		const numberFormat = formatCode(entry.format, formats);
		if (numberFormat) (pivot.dateFormats ??= []).push({ field, numberFormat });
	}
	readViewFilters(
		pivot,
		records,
		part,
		fields.map((field) => field.advanced),
	);
	return pivot;
}
