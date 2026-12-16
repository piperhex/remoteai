// [MS-XLSB] 2.4.203, 2.4.205, 2.4.210 and 2.4.282. A view and its
// drawing frame have a common name. Several views can use a single cache.
import type { Slicer, SlicerCache } from '../model';
import { RT } from './ids';
import { Cursor, readRecords } from './records';

function requireSlicer(value: unknown): asserts value {
	if (!value) throw new Error('Unsupported binary slicer.');
}

export function readBinarySlicers(
	bytes: Uint8Array,
	path: string,
	max: number,
	sheet: number,
): Slicer[] {
	const records = readRecords(bytes, path, max);
	requireSlicer(records[0]?.type === RT.beginSlicers && records.at(-1)?.type === RT.endSlicers);
	const views: Slicer[] = [];
	let active = false;
	for (const { type, data } of records) {
		if (type === RT.endSlicer) {
			requireSlicer(active);
			active = false;
		}
		if (type !== RT.beginSlicer) continue;
		requireSlicer(!active);
		active = true;
		const cursor = new Cursor(data, path);
		const flags = cursor.u8();
		const startItem = cursor.u32();
		const columnCount = cursor.u32();
		const level = cursor.u32();
		const rowHeight = cursor.u32();
		const name = cursor.wide();
		const cache = cursor.wide();
		requireSlicer(
			name &&
				name.length <= 32767 &&
				cache &&
				cache.length <= 255 &&
				level === 0 &&
				columnCount > 0 &&
				columnCount <= 20000 &&
				rowHeight > 0,
		);
		const view: Slicer = {
			name,
			cache,
			sheet,
			startItem,
			columnCount,
			rowHeight,
			showCaption: !!(flags & 1),
			lockedPosition: !!(flags & 8),
		};
		if (flags & 2) view.caption = cursor.wide();
		if (flags & 4) view.style = cursor.wide();
		requireSlicer(!cursor.remaining);
		views.push(view);
	}
	requireSlicer(!active && views.length);
	return views;
}

const crossFilters = ['none', 'showItemsWithDataAtTop', 'showItemsWithNoData'] as const;

export interface BinarySlicerCache {
	cache: SlicerCache;
	/** Indexes in the source PivotCache dictionary, before XML cache compaction. */
	hidden?: number[];
	itemCount?: number;
}

export function readBinarySlicerCache(
	bytes: Uint8Array,
	path: string,
	max: number,
): BinarySlicerCache {
	const records = readRecords(bytes, path, max);
	requireSlicer(
		records[0]?.type === RT.beginSlicerCache && records.at(-1)?.type === RT.endSlicerCache,
	);
	let name: string | undefined;
	let sourceName: string | undefined;
	let source: SlicerCache['source'] | undefined;
	let flags = 0;
	let hideNoData = false;
	let hidden: number[] | undefined;
	let itemCount: number | undefined;
	const pivots: { tabId: number; name: string }[] = [];
	for (const { type, data } of records) {
		const cursor = new Cursor(data, path);
		switch (type) {
			case RT.beginSlicerCacheDef:
				requireSlicer(name === undefined);
				name = cursor.wide();
				sourceName = cursor.wide();
				requireSlicer(name && name.length <= 255 && sourceName && !cursor.remaining);
				break;
			case RT.beginTableSlicerCache: {
				requireSlicer(!source);
				cursor.skip(4);
				const column = cursor.u32();
				const tableId = cursor.u32();
				flags = cursor.u8();
				requireSlicer(tableId && !cursor.remaining);
				source = { kind: 'table', tableId, column };
				break;
			}
			case RT.beginSlicerCacheNative: {
				requireSlicer(!source);
				cursor.skip(4);
				const pivotCacheId = cursor.i32();
				flags = cursor.u8();
				requireSlicer(pivotCacheId > 0 && !cursor.remaining);
				source = { kind: 'pivot', pivotCacheId, pivots };
				break;
			}
			case RT.beginSlicerCacheOlap:
				throw new Error('OLAP slicer');
			case RT.slicerCachePivotTables: {
				const count = cursor.u32();
				requireSlicer(!pivots.length && count && count <= max && count <= cursor.remaining / 8);
				for (let i = 0; i < count; i++) {
					const tabId = cursor.u32();
					const pivot = cursor.wide();
					requireSlicer(tabId && pivot);
					pivots.push({ tabId, name: pivot });
				}
				requireSlicer(!cursor.remaining);
				break;
			}
			case RT.slicerCacheNativeItem: {
				const count = cursor.u32();
				requireSlicer(!hidden && count <= Math.min(max, 1048576) && cursor.remaining === count * 5);
				hidden = [];
				const seen = new Set<number>();
				for (let i = 0; i < count; i++) {
					const index = cursor.u32();
					requireSlicer(index < count && !seen.has(index));
					seen.add(index);
					if (!(cursor.u8() & 1)) hidden.push(index);
				}
				requireSlicer(hidden.length < count);
				itemCount = count;
				break;
			}
			case RT.slicerCacheHideItemsWithNoData:
				cursor.skip(4);
				if (cursor.remaining) hideNoData = !!(cursor.u32() & 1);
				break;
		}
	}
	requireSlicer(
		name && sourceName && source && records.some((r) => r.type === RT.endSlicerCacheDef),
	);
	requireSlicer(source.kind === 'pivot' ? pivots.length && hidden : !pivots.length && !hidden);
	const order = flags & 3;
	const crossFilter = crossFilters[(flags >> 2) & 3];
	requireSlicer((order === 1 || order === 2) && crossFilter);
	const cache: SlicerCache = {
		name,
		sourceName,
		source,
		crossFilter,
		sortOrder: order === 1 ? 'ascending' : 'descending',
		...(!(flags & 16) ? { customListSort: false } : {}),
		...(source.kind === 'pivot' && !(flags & 32) ? { showMissing: false } : {}),
		...(hideNoData ? { hideNoData: true } : {}),
	};
	return { cache, ...(hidden && itemCount !== undefined ? { hidden, itemCount } : {}) };
}
