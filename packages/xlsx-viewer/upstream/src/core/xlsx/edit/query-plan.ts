// Plan the complete refresh against the old ranges before opening an undo step.
import { MAX_ROW, columnLabel, type CellRange } from '../address';
import { forEachCellInRange, getCell } from '../cells';
import type { CellValue, Workbook } from '../model';
import type { QueryTarget } from '../links/query-targets';
import type { QueryField } from '../links/query-fields';
import type { ConnectionRefreshResult } from '../../embedding/data-sources';
import { cellRange } from './range-math';
import { uniqueHeaders } from './table-header-names';

/** Bounds on what one refresh may write. */
export const REFRESH_MAX_ROWS = 1_000_000;
export const REFRESH_MAX_COLUMNS = 1_000;
export const REFRESH_MAX_CELLS = 2_000_000;
export const REFRESH_MAX_TEXT = 32_767;

export class RefreshError extends Error {
	constructor(
		readonly reason: 'blocked' | 'disabled' | 'empty' | 'width',
		message: string,
		/** The first cell the data would have overwritten (`blocked`). */
		readonly cell?: string,
	) {
		super(message);
	}
}

export interface RefreshOutcome {
	rows: number;
	columns: number;
	/** The provider returned more than the bounds allow; the rest was cut. */
	truncated: boolean;
	range: CellRange;
}

const clean = (value: unknown): CellValue => {
	if (typeof value === 'number') return Number.isFinite(value) ? value : null;
	if (typeof value === 'string') return value.slice(0, REFRESH_MAX_TEXT);
	return typeof value === 'boolean' ? value : null;
};

/** Bounded copy of the provider's table: headers as text, rows as plain values. */
export function bounded(result: ConnectionRefreshResult): {
	headers: string[] | undefined;
	rows: CellValue[][];
	truncated: boolean;
} {
	let truncated = false;
	let width = result.columns?.length ?? 0;
	// A late wide row can otherwise be silently shortened to the first block's width.
	for (let i = 0; i < Math.min(result.rows.length, REFRESH_MAX_ROWS); i++) {
		const row = result.rows[i];
		if (!Array.isArray(row))
			throw new RefreshError('blocked', 'This query table cannot be refreshed.');
		width = Math.max(width, row.length);
	}
	const columns = Math.min(width, REFRESH_MAX_COLUMNS);
	if (width > columns || result.columns?.slice(0, columns).some((name) => name.length > 255))
		truncated = true;
	const headers = result.columns
		? Array.from({ length: columns }, (_, i) => String(result.columns?.[i] ?? '').slice(0, 255))
		: undefined;
	const rows: CellValue[][] = [];
	let cells = 0;
	for (const row of result.rows) {
		if (rows.length >= REFRESH_MAX_ROWS || cells + columns > REFRESH_MAX_CELLS) {
			truncated = true;
			break;
		}
		if (
			row.length > columns ||
			row
				.slice(0, columns)
				.some(
					(value) =>
						(typeof value === 'string' && value.length > REFRESH_MAX_TEXT) ||
						(typeof value === 'number' && !Number.isFinite(value)),
				)
		)
			truncated = true;
		rows.push(Array.from({ length: columns }, (_, c) => clean(row[c])));
		cells += columns;
	}
	return { headers, rows, truncated };
}

/** Header texts as Excel names them: empty ones become ColumnN, repeats get a number. */
export function headerNames(names: readonly string[]): string[] {
	return uniqueHeaders([...names]);
}

/** Everything a refresh will write, decided before any cell is touched. */
export interface Plan {
	target: QueryTarget;
	next: CellRange;
	/** Output column to field index. Calculated table columns have no provider field. */
	fields: readonly QueryField[];
	/** The header row to write; undefined keeps the existing one (or there is none). */
	headers: string[] | undefined;
	/** Header names the table gets (the existing ones when the provider sent none). */
	names: string[] | undefined;
	hasHeaderRow: boolean;
	rows: CellValue[][];
	truncated: boolean;
}

/**
 * Checks `result` against `target` and decides what to write. Throws `RefreshError('blocked')`
 * when overwrite mode would destroy cells outside the old result,
 * and `RefreshError('width')` when the column count differs, which would leave the saved
 * query table fields out of step with the sheet.
 */
export function plan(
	workbook: Workbook,
	target: QueryTarget,
	data: ReturnType<typeof bounded>,
): Plan {
	if (target.disabled) throw new RefreshError('disabled', 'This query table cannot be refreshed.');
	const sheet = workbook.sheets[target.sheet];
	if (!sheet) throw new RangeError(`No sheet at index ${target.sheet}`);
	const old = target.range;
	const oldWidth = old.end.col - old.start.col + 1;
	const width = data.headers?.length ?? data.rows[0]?.length ?? 0;
	if (data.rows.length === 0 && !data.headers)
		throw new RefreshError('empty', 'The connection returned no data.');
	let field = 0;
	const fields =
		target.fields ??
		Array.from({ length: oldWidth }, (_, i): QueryField =>
			target.table?.columns[i]?.calculatedColumnFormula ? 'calculated' : field++,
		);
	const imported = fields.filter((id): id is number => typeof id === 'number');
	if (
		fields.length !== oldWidth ||
		width !== imported.length ||
		new Set(imported).size !== width ||
		imported.some((id) => !Number.isInteger(id) || id < 0 || id >= width) ||
		(target.table && target.table.columns.length !== oldWidth) ||
		oldWidth * data.rows.length > REFRESH_MAX_CELLS
	)
		throw new RefreshError(
			'width',
			'The data has a different number of columns than the query table, which this editor cannot change.',
		);
	const hasHeaderRow = target.headers;
	if (!hasHeaderRow && !data.rows.length)
		throw new RefreshError('empty', 'The connection returned no data.');
	const existing = Array.from({ length: oldWidth }, (_, i) => {
		const value = getCell(sheet, old.start.row, old.start.col + i)?.value;
		return typeof value === 'string' ? value : value == null ? '' : String(value);
	});
	// Generated and worksheet-owned headers stay in their cells. Reserve them before
	// naming the provider columns so a collision cannot silently rename a formula column.
	const fixed = new Set(fields.flatMap((id, i) => (typeof id === 'number' ? [] : [i])));
	const headers =
		hasHeaderRow && data.headers
			? uniqueHeaders(
					fields.map((id, i) =>
						typeof id === 'number'
							? data.headers![id]!
							: (target.table?.columns[i]?.name ?? existing[i]!),
					),
					fixed,
				)
			: undefined;
	const names = hasHeaderRow
		? (headers ?? target.table?.columns.map((c) => c.name) ?? headerNames(existing))
		: undefined;
	const total =
		(hasHeaderRow ? 1 : 0) +
		Math.max(target.table ? 1 : 0, data.rows.length) +
		(target.table?.totalsRow ? 1 : 0);
	const next: CellRange = {
		start: old.start,
		end: { row: old.start.row + Math.max(total, 1) - 1, col: old.end.col },
	};
	if (next.end.row > MAX_ROW)
		throw new RefreshError('blocked', 'This query table cannot be refreshed.');
	const totals = Number(!!target.table?.totalsRow);
	if (next.end.row < old.end.row) {
		const removed = cellRange(
			next.end.row + 1 - totals,
			old.start.col,
			old.end.row - totals,
			old.end.col,
		);
		forEachCellInRange(sheet, removed, (cell, row, col) => {
			const role = fields[col - old.start.col];
			if (typeof role === 'number' || role === 'row') return;
			if (role !== 'keep' && cell.formula) return;
			if (
				cell.formula ||
				cell.value !== null ||
				cell.inCellPicture ||
				cell.cellMetadata !== undefined
			)
				throw new RefreshError(
					'blocked',
					'This query table cannot be refreshed.',
					`${columnLabel(col)}${row + 1}`,
				);
		});
	}
	for (
		let row = old.end.row + 1;
		target.growShrink === 'overwriteClear' && row <= next.end.row;
		row++
	)
		for (let col = next.start.col; col <= next.end.col; col++) {
			const cell = getCell(sheet, row, col);
			if (
				cell &&
				(cell.value !== null ||
					cell.formula !== undefined ||
					cell.cellMetadata !== undefined ||
					cell.valueMetadata !== undefined ||
					cell.inCellPicture ||
					cell.arrayRange ||
					'spillAnchor' in cell)
			)
				throw new RefreshError(
					'blocked',
					'The refreshed data would overwrite cells outside the query table. Make room below or to the right of the table and refresh again.',
					`${columnLabel(col)}${row + 1}`,
				);
		}
	return {
		target,
		next,
		fields,
		headers,
		names,
		hasHeaderRow,
		rows: data.rows,
		truncated: data.truncated,
	};
}
