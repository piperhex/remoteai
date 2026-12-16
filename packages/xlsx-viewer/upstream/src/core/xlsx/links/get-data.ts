// Data > Get Data > From Text/CSV and From Workbook: the rows of a file the user picked become a
// new sheet holding a table. Only values come across (no formulas, macros or links from the file),
// bounded in rows, columns and cells; number formats of each column are kept.
import type { CellRange } from '../address';
import { usedRange } from '../cells';
import type { CellValue, Table, Workbook } from '../model';
import type { EditSession } from '../edit/types';
import { nextSheetName, sheetByName, validateSheetName } from '../workbook';

export const GET_DATA_MAX_ROWS = 1_048_575;
export const GET_DATA_MAX_COLUMNS = 16_384;
export const GET_DATA_MAX_CELLS = 4_000_000;

export interface GetDataResult {
	sheet: number;
	table: Table;
	range: CellRange;
	/** The file had more data than the bounds allow. */
	truncated: boolean;
}

export class GetDataError extends Error {}

/** `text` without leading and trailing apostrophes, in linear time. */
function trimQuotes(text: string): string {
	let start = 0;
	let end = text.length;
	while (start < end && text[start] === "'") start++;
	while (end > start && text[end - 1] === "'") end--;
	return text.slice(start, end);
}

/** A valid, unused sheet name close to `wanted`. */
function sheetNameFor(workbook: Workbook, wanted: string): string {
	const base = trimQuotes(wanted.replace(/[/?*[\]:]/g, ' '))
		.trim()
		.slice(0, 28);
	for (const candidate of [base, ...Array.from({ length: 99 }, (_, i) => `${base} ${i + 2}`)])
		if (
			candidate &&
			!validateSheetName(workbook, candidate.slice(0, 31)) &&
			!sheetByName(workbook, candidate)
		)
			return candidate.slice(0, 31);
	return nextSheetName(workbook);
}

/** The used range of `source` (its first non-empty sheet unless `sheetIndex` picks one). */
export function importableSheet(source: Workbook, sheetIndex?: number): number {
	if (sheetIndex !== undefined) return sheetIndex;
	const first = source.sheets.findIndex((s) => usedRange(s));
	return first < 0 ? 0 : first;
}

/**
 * Adds a sheet named after the source sheet and fills it with the source's used range as a
 * table (the first row is the header row). One undo step. Throws when the sheet is empty.
 */
export function importAsTable(
	session: EditSession,
	source: Workbook,
	options: { sheet?: number; name?: string } = {},
): GetDataResult {
	const index = importableSheet(source, options.sheet);
	const from = source.sheets[index];
	const used = from && usedRange(from);
	if (!from || !used) throw new GetDataError('The file has no data to import.');
	const rows = Math.min(used.end.row - used.start.row + 1, GET_DATA_MAX_ROWS);
	let columns = Math.min(used.end.col - used.start.col + 1, GET_DATA_MAX_COLUMNS);
	let truncated =
		rows < used.end.row - used.start.row + 1 || columns < used.end.col - used.start.col + 1;
	const rowLimit = Math.max(1, Math.floor(GET_DATA_MAX_CELLS / columns));
	const kept = Math.min(rows, rowLimit);
	if (kept < rows) truncated = true;
	columns = Math.max(1, columns);
	const grid: CellValue[][] = [];
	for (let r = 0; r < kept; r++) {
		const line = from.rows.get(used.start.row + r);
		grid.push(
			Array.from({ length: columns }, (_, c) => {
				const value = line?.get(used.start.col + c)?.value ?? null;
				return typeof value === 'object' && value !== null ? null : value;
			}),
		);
	}
	const range: CellRange = {
		start: { row: 0, col: 0 },
		end: { row: kept - 1, col: columns - 1 },
	};
	let result: GetDataResult | undefined;
	session.batch('Get data', () => {
		const name = sheetNameFor(session.workbook, options.name ?? from.name);
		const sheet = session.addSheet(name);
		session.setRangeValues(sheet, { row: 0, col: 0 }, grid);
		for (let c = 0; c < columns; c++) {
			const style = from.rows.get(used.start.row + 1)?.get(used.start.col + c)?.styleId;
			const numFmt = style ? source.styles[style]?.numFmt : undefined;
			if (numFmt && numFmt !== 'General' && kept > 1)
				session.applyStyle(sheet, [{ start: { row: 1, col: c }, end: { row: kept - 1, col: c } }], {
					numFmt,
				});
		}
		const table = session.createTable(sheet, range, true);
		result = { sheet, table, range, truncated };
	});
	if (!result) throw new GetDataError('The data could not be imported.');
	return result;
}
