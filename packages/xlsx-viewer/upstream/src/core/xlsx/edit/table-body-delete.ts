import type { CellRange } from '../address';
import { getCell, putCell } from '../cells';
import type { Table, Workbook, Worksheet } from '../model';
import { intersectsPivot } from '../pivot/regions';
import { bandZone } from './band-guards';
import type { AxisShift } from './range-math';
import { shiftTableCells } from './shift-band';
import { moveViewFilter } from './shift-named-views';
import { shiftSortState } from './shift-sort-states';
import { rowIsEmpty } from './table-rows';

interface EmptyBody {
	range: CellRange;
	sort: Table['sortState'];
	styles: Map<number, number>;
}

/** Delete Rows can remove an entire table, but cannot promote a data
 * cell to the header. A surviving header needs one blank data row. */
export function emptiedTableBodies(sheet: Worksheet, shift: AxisShift) {
	const empty = new Map<number, EmptyBody>();
	if (shift.axis !== 'row' || shift.count >= 0) return empty;
	const last = shift.at - shift.count - 1;
	for (const table of sheet.tables) {
		const { start, end } = table.range;
		if (!table.headerRow || start.row > last) continue;
		if (shift.at <= start.row) {
			if (last < end.row) throw new Error('The table headers must remain in the same row.');
			continue;
		}
		const bottom = end.row - Number(table.totalsRow);
		if (shift.at !== start.row + 1 || bottom < shift.at || last < bottom) continue;
		if (empty.has(table.id)) throw new Error('Cannot shift cells: a table would be split.');
		const styles = new Map<number, number>();
		for (let col = start.col; col <= end.col; col++) {
			const style = getCell(sheet, shift.at, col)?.styleId;
			if (style !== undefined) styles.set(col, style);
		}
		// Keep the original state before shiftSortStates drops the deleted span.
		empty.set(table.id, { range: table.range, sort: table.sortState, styles });
	}
	return empty;
}

/** The rest of the sheet moves by the full deleted span. Only the table
 * columns need room for a new body if totals or other data moved up. */
export function restoreTableBodies(
	book: Workbook,
	sheet: Worksheet,
	empty: ReadonlyMap<number, EmptyBody>,
): void {
	for (const [id, { range, sort, styles }] of empty) {
		const current = () => {
			const table = sheet.tables.find((item) => item.id === id);
			if (
				!table ||
				table.range.start.row !== range.start.row ||
				table.range.start.col !== range.start.col ||
				table.range.end.col !== range.end.col
			)
				throw new Error('Cannot shift cells: a table would be split.');
			return table;
		};
		const row = range.start.row + 1;
		const band = { lo: range.start.col, hi: range.end.col };
		const before = current();
		if (before.totalsRow || !rowIsEmpty(sheet, row, band.lo, band.hi, before)) {
			const insert = { axis: 'row' as const, at: row, count: 1 };
			if (intersectsPivot(sheet, bandZone(insert, band)))
				throw new Error('A table cannot overlap a PivotTable.');
			shiftTableCells(book, sheet, insert, band);
		}
		const table = current();
		if (!rowIsEmpty(sheet, row, band.lo, band.hi, table))
			throw new Error('Cannot shift cells: a table would be split.');
		for (const [col, styleId] of styles)
			if (!getCell(sheet, row, col)) putCell(sheet, row, col, { value: null, styleId });
		table.range = { start: range.start, end: { col: band.hi, row: row + Number(table.totalsRow) } };
		moveViewFilter(sheet, id, range, table.range);
		// Excel's saved A2:D9 sort becomes A2:D2, with B2 and D2 as its keys.
		if (sort && !sort.columnSort) {
			const next = shiftSortState(sort, ({ start, end }) =>
				start.col < band.lo || end.col > band.hi
					? undefined
					: { start: { row, col: start.col }, end: { row, col: end.col } },
			);
			if (next) table.sortState = next;
		}
	}
}
