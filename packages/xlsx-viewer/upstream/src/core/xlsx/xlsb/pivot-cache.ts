// [MS-XLSB] 2.2.5.2. Keep the last refresh's records separate from today's source
// cells. A field's item indexes are in cache order, independent of the view order.
import { NS } from '../../xml/index';
import { formatRange, quoteSheetName } from '../address';
import { ymdToSerial } from '../formula/date-serial';
import type { CellValue, Workbook } from '../model';
import { pivotSourceData } from '../pivot/data';
import { pivotSourceRange } from '../pivot/source';
import type { SourceIndex } from '../read/package';
import { RT } from './ids';
import { Cursor, onGrid, readRecords } from './records';
import { binaryCellError } from './sheet';
import { toRange } from './sheet-props';

export interface CacheField {
	name: string;
	format: number;
	flags: number;
	items: CellValue[];
}

export interface BinaryCache {
	slicerCacheId?: number;
	source: string;
	fields: CacheField[];
	records: CellValue[][];
}

export function requirePivot(condition: unknown): asserts condition {
	if (!condition) throw new Error('Unsupported binary PivotTable');
}

function sourceReference(cursor: Cursor): string {
	const named = cursor.u8() & 1;
	const builtin = cursor.u8() & 1;
	const flags = cursor.u8();
	requirePivot(!builtin && !(flags & 1));
	const sheet = flags & 2 ? cursor.wide() : undefined;
	if (named) return cursor.wide();
	const range = cursor.rfx();
	requirePivot(sheet && onGrid(range));
	return `${quoteSheetName(sheet)}!${formatRange(toRange(range))}`;
}

function dateItem(cursor: Cursor, date1904: boolean): number {
	const year = cursor.u16();
	const month = cursor.u16();
	const day = cursor.u8();
	const serial = ymdToSerial(year, month, day, date1904);
	const hr = cursor.u8();
	const min = cursor.u8();
	const sec = cursor.u8();
	requirePivot(
		serial !== undefined &&
			month >= 1 &&
			month <= 12 &&
			day <= 31 &&
			hr < 24 &&
			min < 60 &&
			sec < 60,
	);
	return serial + (hr * 3600 + min * 60 + sec) / 86400;
}

function readItem(type: number, cursor: Cursor, date1904: boolean): CellValue {
	switch (type) {
		case RT.pcdiMissing:
			return null;
		case RT.pcdiNumber: {
			const value = cursor.f64();
			requirePivot(Number.isFinite(value));
			return value;
		}
		case RT.pcdiBoolean:
			return cursor.u8() !== 0;
		case RT.pcdiError:
			return binaryCellError(cursor.u8());
		case RT.pcdiString:
			return cursor.wide();
		case RT.pcdiDatetime:
			return dateItem(cursor, date1904);
		default:
			throw new Error('Unsupported pivot cache item');
	}
}

function sharedItem(field: CacheField, cursor: Cursor): CellValue {
	const value = field.items[cursor.u32()];
	requirePivot(value !== undefined);
	return value;
}

function packedItem(field: CacheField, cursor: Cursor, date1904: boolean) {
	if (field.items.length) return sharedItem(field, cursor);
	if (field.flags & 0x40) return readItem(RT.pcdiNumber, cursor, date1904);
	if ((field.flags & 12) === 4) return dateItem(cursor, date1904);
	return cursor.wide();
}

function cacheRows(
	bytes: Uint8Array,
	part: string,
	fields: CacheField[],
	date1904: boolean,
	max: number,
	reserve: (cells: number) => void,
): CellValue[][] {
	const rows: CellValue[][] = [];
	let row: CellValue[] | undefined;
	let count = -1;
	for (const { type, data } of readRecords(bytes, part, max)) {
		const cursor = new Cursor(data, part);
		if (type === RT.beginPivotCacheRecords) {
			requirePivot(count === -1);
			count = cursor.u32();
			requirePivot(count * fields.length <= 1_000_000);
			reserve(count * fields.length);
		} else if (type === RT.endPivotCacheRecords) {
			requirePivot(!row && rows.length === count);
			return rows;
		} else if (type === RT.pcrRecord || type === RT.pcrRecordDt) {
			requirePivot(!row && rows.length < count);
			if (type === RT.pcrRecordDt) row = [];
			else {
				rows.push(fields.map((field) => packedItem(field, cursor, date1904)));
				requirePivot(!cursor.remaining);
			}
		} else {
			requirePivot(row);
			const field = fields[row.length]!;
			row.push(
				type === RT.pcdiIndex ? sharedItem(field, cursor) : readItem(type, cursor, date1904),
			);
			if (row.length === fields.length) {
				rows.push(row);
				row = undefined;
			}
		}
	}
	throw new Error('Incomplete pivot cache records');
}

const runTypes = new Map([
	[1, RT.pcdiNumber],
	[2, RT.pcdiString],
	[16, RT.pcdiError],
	[32, RT.pcdiDatetime],
]);

export function readBinaryCache(
	book: Workbook,
	source: SourceIndex,
	part: string,
	max: number,
	reserve: (cells: number) => void,
): BinaryCache {
	const bytes = source.bytes(part);
	requirePivot(bytes);
	const fields: CacheField[] = [];
	let field: CacheField | undefined;
	let local = false;
	let reference: string | undefined;
	let count = -1;
	let itemCount: number | undefined;
	let slicerCacheId: number | undefined;
	const records = readRecords(bytes, part, max);
	requirePivot(
		records[0]?.type === RT.beginPivotCacheDef && records.at(-1)?.type === RT.endPivotCacheDef,
	);
	for (const { type, data } of records) {
		const cursor = new Cursor(data, part);
		switch (type) {
			case RT.beginPcd14: {
				// The x14 id used by slicers is distinct from the workbook cache id.
				cursor.skip(5);
				const id = cursor.i32();
				requirePivot(slicerCacheId === undefined && id >= 0);
				slicerCacheId = id;
				break;
			}
			case RT.beginPcdSource:
				requirePivot(!local && cursor.u32() === 0);
				local = true;
				break;
			case RT.beginPcdsRange:
				requirePivot(local && !reference);
				reference = sourceReference(cursor);
				break;
			case RT.beginPcdFields:
				count = cursor.u32();
				requirePivot(count && count <= 16384);
				break;
			case RT.beginPcdField: {
				const flags = cursor.u16();
				requirePivot(!field && fields.length < count && (flags & 0x115) === 4);
				const format = cursor.u32();
				cursor.skip(14);
				field = { name: cursor.wide(), format, flags: 0, items: [] };
				fields.push(field);
				break;
			}
			case RT.endPcdField:
				requirePivot(field && itemCount === undefined);
				field = undefined;
				break;
			case RT.beginPcdfAtbl:
				requirePivot(field && itemCount === undefined);
				field.flags = cursor.u16();
				itemCount = cursor.u32();
				reserve(itemCount);
				break;
			case RT.endPcdfAtbl:
				requirePivot(field && field.items.length === itemCount);
				itemCount = undefined;
				break;
			case RT.beginPcdiRun: {
				const kind = runTypes.get(cursor.u16());
				const length = cursor.u32();
				requirePivot(
					kind && field && itemCount !== undefined && field.items.length + length <= itemCount,
				);
				for (let i = 0; i < length; i++) field.items.push(readItem(kind, cursor, book.date1904));
				break;
			}
			case RT.beginPcdfGroup:
			case RT.beginPcdCalcItems:
				throw new Error('Grouped or calculated pivot cache');
			default:
				if (type >= RT.pcdiMissing && type <= RT.pcdiDatetime) {
					requirePivot(field && itemCount !== undefined && field.items.length < itemCount);
					field.items.push(readItem(type, cursor, book.date1904));
				}
		}
	}
	requirePivot(
		reference &&
			!field &&
			fields.length === count &&
			fields.every((entry) => entry.name.trim()) &&
			new Set(fields.map((entry) => entry.name.toLowerCase())).size === count,
	);
	const resolved = pivotSourceRange(book, 0, reference);
	const { start, end } = resolved.range;
	requirePivot(end.col - start.col + 1 === count && end.row > start.row);
	const cells = (end.row - start.row + 1) * count;
	requirePivot(cells <= 1_000_000);
	const path = source.targetOfType(part, `${NS.r}/pivotCacheRecords`);
	if (path) {
		const raw = source.bytes(path);
		requirePivot(raw);
		const rows = cacheRows(raw, path, fields, book.date1904, max, reserve);
		requirePivot(rows.length);
		return {
			fields,
			source: resolved.source,
			records: rows,
			...(slicerCacheId ? { slicerCacheId } : {}),
		};
	}
	// saveData may be off. Rebuild only when the source headers still match.
	reserve(cells);
	const data = pivotSourceData(book, 0, reference);
	requirePivot(fields.every((entry, i) => entry.name === data.fields[i]));
	return {
		fields,
		source: resolved.source,
		records: data.records,
		...(slicerCacheId ? { slicerCacheId } : {}),
	};
}
