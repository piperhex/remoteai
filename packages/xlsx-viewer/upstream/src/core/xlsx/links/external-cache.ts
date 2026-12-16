// Update Values: the cell ranges the workbook's formulas and names ask of one linked workbook, and
// the values read for them from the linked workbook's bytes (supplied by the host's file provider).
import { MAX_COL, MAX_ROW, parseRange, type CellRange } from '../address';
import { getCell } from '../cells';
import { forEachChart } from '../drawing-charts';
import { sheetByName } from '../workbook';
import type {
	CellValue,
	ExternalDefinedName,
	ExternalLink,
	ExternalSheetCache,
	Workbook,
} from '../model';
import { loadWorkbook } from '../load/detect';
import { externalLinksOf } from './external-eval';
import { MAX_LINK_CELLS, MAX_LINK_SHEETS } from './external-read';
import { chartReferences } from '../../chart/references';
import { requestsOf } from './external-refs';
import { externalNameTarget } from './external-names';
import { prepareNameRefresh } from './refresh-names';

/** Bounds for one update: ranges asked, cells copied and sheets named. */
export const MAX_LINK_RANGES = 20_000;
export const MAX_UPDATE_CELLS = MAX_LINK_CELLS;
export const MAX_UPDATE_SHEETS = MAX_LINK_SHEETS;

/** Reject the whole refresh before replacing a good cache with a partial one. */
function tooLarge(): never {
	throw new RangeError('The linked workbook update is too large. The saved values were kept.');
}

/** The ranges asked of one sheet of a linked workbook. */
export interface SheetRequest {
	sheet: string;
	ranges: CellRange[];
}

/** Every range the workbook reads from link `book` (one based), grouped by sheet name. */
export function collectLinkRequests(workbook: Workbook, book: number): SheetRequest[] {
	const link = externalLinksOf(workbook)[book - 1];
	return collectRequests(workbook, book, (prefix, name) => externalNameTarget(link, prefix, name));
}

function collectRequests(
	workbook: Workbook,
	book: number,
	resolve: Parameters<typeof requestsOf>[1],
): SheetRequest[] {
	const sheets = new Map<string, SheetRequest>();
	const seen = new Set<string>();
	const add = (formula: string): void => {
		for (const request of requestsOf(formula, resolve)) {
			if (request.book !== book) continue;
			const range = parseRange(request.ref.replace(/\$/g, ''));
			if (!range) continue;
			const key = request.sheet.toLowerCase();
			const address = `${key}:${range.start.row}:${range.start.col}:${range.end.row}:${range.end.col}`;
			if (seen.has(address)) continue;
			if (seen.size >= MAX_LINK_RANGES) tooLarge();
			seen.add(address);
			let entry = sheets.get(key);
			if (!entry) {
				if (sheets.size >= MAX_UPDATE_SHEETS) tooLarge();
				sheets.set(key, (entry = { sheet: request.sheet, ranges: [] }));
			}
			entry.ranges.push(range);
		}
	};
	for (const sheet of workbook.sheets) {
		for (const row of sheet.rows.values())
			for (const cell of row.values()) if (cell.formula) add(cell.formula);
		forEachChart(sheet.drawings, (chart) => {
			if (chart.chartSpace)
				for (const { source } of chartReferences(chart.chartSpace)) add(source.formula!);
		});
	}
	for (const name of workbook.definedNames) add(name.formula);
	return [...sheets.values()];
}

/** The values of `requests` read from `linked`, aligned to the sheet names of `link`. */
export function cacheFromWorkbook(
	link: ExternalLink,
	linked: Workbook,
	requests: readonly SheetRequest[],
): { sheetNames: string[]; sheets: ExternalSheetCache[] } {
	const sheetNames = [...link.sheetNames];
	if (sheetNames.length > MAX_UPDATE_SHEETS) tooLarge();
	const bySheet = new Map<string, CellRange[]>();
	let remaining = MAX_LINK_RANGES;
	for (const request of requests) {
		remaining -= request.ranges.length;
		if (remaining < 0) tooLarge();
		const key = request.sheet.toLowerCase();
		if (!sheetNames.some((n) => n.toLowerCase() === key)) {
			if (sheetNames.length >= MAX_UPDATE_SHEETS) tooLarge();
			sheetNames.push(request.sheet);
		}
		const ranges = bySheet.get(key) ?? [];
		ranges.push(...request.ranges);
		bySheet.set(key, ranges);
	}
	let budget = MAX_UPDATE_CELLS;
	const sheets = sheetNames.map((name, index): ExternalSheetCache => {
		const ranges = bySheet.get(name.toLowerCase()) ?? [];
		const previous = link.sheets[index];
		if (!ranges.length && !previous?.cells.size)
			return previous ?? { cells: new Map(), uncached: true };
		const source = sheetByName(linked, name);
		const cells = new Map<string, CellValue>();
		if (!source) {
			budget -= previous?.cells.size ?? 0;
			if (budget < 0) tooLarge();
			return { refreshError: true, cells: previous?.cells ?? cells };
		}
		const take = (row: number, col: number) => {
			const key = `${row}:${col}`;
			if (cells.has(key)) return;
			const cell = getCell(source, row, col);
			const value = cell?.value;
			if (cell?.formula !== undefined && (value == null || linked.valuesStale))
				throw new RangeError('A linked formula needs recalculation. The saved values were kept.');
			if (value === null || value === undefined) return;
			if (--budget < 0) tooLarge();
			cells.set(key, value);
		};
		// Cached addresses can also feed carried parts such as charts and pivot caches.
		for (const key of previous?.cells.keys() ?? []) {
			const colon = key.indexOf(':');
			take(Number(key.slice(0, colon)), Number(key.slice(colon + 1)));
		}
		for (const { start, end } of ranges) {
			if (
				![start.row, start.col, end.row, end.col].every(Number.isSafeInteger) ||
				start.row < 0 ||
				start.col < 0 ||
				end.row > MAX_ROW ||
				end.col > MAX_COL ||
				start.row > end.row ||
				start.col > end.col
			)
				tooLarge();
			const visitRow = (row: number) => {
				const rowCells = source.rows.get(row);
				if (!rowCells) return;
				if (end.col - start.col < rowCells.size) {
					for (let col = start.col; col <= end.col; col++) take(row, col);
				} else {
					for (const col of rowCells.keys()) if (col >= start.col && col <= end.col) take(row, col);
				}
			};
			if (end.row - start.row < source.rows.size) {
				for (let row = start.row; row <= end.row; row++) visitRow(row);
			} else {
				for (const row of source.rows.keys()) if (row >= start.row && row <= end.row) visitRow(row);
			}
		}
		return { cells };
	});
	return { sheetNames, sheets };
}

/**
 * Reads the values the workbook needs from a linked workbook's bytes. The bytes come from the
 * host's file provider; nothing is fetched here. Throws when they are not a workbook.
 */
export async function readLinkedValues(
	workbook: Workbook,
	index: number,
	bytes: Uint8Array,
	fileName?: string,
): Promise<{
	sheetNames: string[];
	sheets: ExternalSheetCache[];
	definedNames?: ExternalDefinedName[];
}> {
	const link = externalLinksOf(workbook)[index];
	if (!link) throw new RangeError(`No link at index ${index}`);
	const linked = await loadWorkbook(bytes, fileName === undefined ? {} : { fileName });
	if (link !== externalLinksOf(workbook)[index]) throw new RangeError('The link does not exist.');
	const names = prepareNameRefresh(link, linked, index + 1);
	const requests = collectRequests(workbook, index + 1, names.resolve);
	const cache = cacheFromWorkbook(link, linked, requests);
	const definedNames = names.updated();
	return definedNames ? { ...cache, definedNames } : cache;
}
