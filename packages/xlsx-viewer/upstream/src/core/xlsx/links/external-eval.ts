// Answers an external reference (`[1]Sheet1!A1:B2`) from the values cached for its link, the way
// Excel does while the linked workbook is closed.
import type { CellRange } from '../address';
import type { SheetPrefix } from '../formula/ast';
import { ERR, Matrix, MAX_ARRAY_CELLS, type Scalar, type Value } from '../formula/values';
import type { ExternalLink, ExternalSheetCache, Workbook } from '../model';

/** The links as they stand: the edited list, else the ones read from the package. */
export const externalLinksOf = (workbook: Workbook): readonly ExternalLink[] =>
	workbook.dataLinks?.externalLinks ?? workbook.externalLinks ?? [];

const extents = new WeakMap<ExternalSheetCache, { rows: number; cols: number }>();

function extentOf(cache: ExternalSheetCache): { rows: number; cols: number } {
	let known = extents.get(cache);
	if (!known) {
		known = { rows: 0, cols: 0 };
		for (const key of cache.cells.keys()) {
			const [row, col] = key.split(':').map(Number) as [number, number];
			known.rows = Math.max(known.rows, row + 1);
			known.cols = Math.max(known.cols, col + 1);
		}
		extents.set(cache, known);
	}
	return known;
}

/** An absent cache cannot answer even a single-cell reference. An empty one can. */
export function externalSheetCache(
	workbook: Workbook,
	prefix: SheetPrefix,
): ExternalSheetCache | undefined {
	if (prefix.sheet2 !== undefined) return undefined;
	const link = externalLinksOf(workbook)[Number(prefix.book) - 1];
	if (!link) return undefined;
	const lower = prefix.sheet.toLowerCase();
	const index = link.sheetNames.findIndex((name) => name.toLowerCase() === lower);
	const cache = index >= 0 ? link.sheets[index] : undefined;
	return cache?.uncached || cache?.refreshError ? undefined : cache;
}

/** The value of `range` on the linked sheet `prefix` names: `#REF!` when the link or sheet is unknown. */
export function externalRefValue(workbook: Workbook, prefix: SheetPrefix, range: CellRange): Value {
	const cache = externalSheetCache(workbook, prefix);
	if (!cache) return ERR.REF;
	const at = (row: number, col: number): Scalar => cache.cells.get(`${row}:${col}`) ?? null;
	const { start, end } = range;
	if (start.row === end.row && start.col === end.col) return at(start.row, start.col);
	// Cells beyond the cached extent are empty: clip a whole column or row to what was cached.
	const bounds = extentOf(cache);
	const lastRow = Math.min(end.row, Math.max(start.row, bounds.rows - 1));
	const lastCol = Math.min(end.col, Math.max(start.col, bounds.cols - 1));
	if ((lastRow - start.row + 1) * (lastCol - start.col + 1) > MAX_ARRAY_CELLS) return ERR.VALUE;
	const rows: Scalar[][] = [];
	for (let row = start.row; row <= lastRow; row++) {
		const line: Scalar[] = [];
		for (let col = start.col; col <= lastCol; col++) line.push(at(row, col));
		rows.push(line);
	}
	return new Matrix(rows);
}
