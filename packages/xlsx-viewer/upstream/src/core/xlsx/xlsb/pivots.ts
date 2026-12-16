import { RELATIONSHIP_TYPES as REL } from '../../opc/index';
import { rangesIntersect } from '../address';
import type { Workbook, Worksheet } from '../model';
import { admitPivotOutput } from '../pivot/captions-read';
import { intersectsPivot } from '../pivot/regions';
import { isWorkbookTooLargeError } from '../read/limits';
import type { SourceIndex } from '../read/package';
import { type BinaryCache, readBinaryCache, requirePivot } from './pivot-cache';
import { readBinaryView } from './pivot-view';
import { readRecords } from './records';
import type { XlsbBook } from './workbook';

/** Resolve both the workbook's cache id and the view's own relationship. The
 * converted copy writes new XML parts, never a .bin relationship into an .xlsx. */
export function loadBinaryPivots(
	workbook: Workbook,
	source: SourceIndex,
	book: XlsbBook,
	bookPart: string,
	parts: ReadonlyMap<string, Worksheet>,
	formats: ReadonlyMap<number, string> | undefined,
	max: number,
	warn: (message: string) => void,
): Map<number, BinaryCache> {
	const byId = new Map<number, BinaryCache>();
	const caches = new Map<string, BinaryCache | null>();
	const names = new Set<string>();
	const rels = source.rels(bookPart);
	// Cache reuse can multiply the work far beyond the number of BIFF records.
	let remaining = 5_000_000;
	const reserve = (cells: number) => {
		requirePivot(cells <= remaining);
		remaining -= cells;
	};
	for (const [part, sheet] of parts) {
		try {
			const bytes = source.bytes(part);
			const path = source.targetOfType(part, REL.pivotCacheDefinition);
			requirePivot(bytes && path && /\.bin$/i.test(path) && source.rels(part).size === 1);
			const getCache = (id: number) => {
				const rel = rels.get(book.cacheIds?.get(id) ?? '');
				requirePivot(
					rel?.type === REL.pivotCacheDefinition && source.target(bookPart, rel) === path,
				);
				if (!caches.has(path)) {
					caches.set(path, null);
					caches.set(path, readBinaryCache(workbook, source, path, max, reserve));
				}
				const cache = caches.get(path);
				requirePivot(cache);
				byId.set(id, cache);
				reserve(cache.fields.length * cache.records.length);
				return cache;
			};
			const pivot = readBinaryView(
				readRecords(bytes, part, max),
				part,
				getCache,
				formats,
				workbook.date1904,
				reserve,
			);
			const key = pivot.name.toLowerCase();
			requirePivot(
				!names.has(key) &&
					!intersectsPivot(sheet, pivot.location) &&
					!sheet.tables.some((table) => rangesIntersect(table.range, pivot.location)) &&
					!sheet.merges.some((range) => rangesIntersect(range, pivot.location)),
			);
			admitPivotOutput(pivot, sheet, pivot.captions ?? {});
			names.add(key);
			(sheet.pivotTables ??= []).push(pivot);
		} catch (error) {
			if (isWorkbookTooLargeError(error)) throw error;
			warn(
				`Some PivotTables on "${sheet.name}" could not be converted. Their displayed cells are kept without refresh or filter controls.`,
			);
		}
	}
	return byId;
}
