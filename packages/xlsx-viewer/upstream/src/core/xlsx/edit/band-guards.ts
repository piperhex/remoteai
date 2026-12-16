// What Excel does with merged ranges and tables that a band shift (Insert cells, Delete cells)
// reaches only in part. Measured with `scripts/office/xlsx/record-xlsx-structural-shifts.ps1`
// (`__fixtures__/excel-structural-shifts.json`):
// - a merged range crossing the band's edge is unmerged (Excel asks first);
// - a table the shift reaches is moved only when the band spans exactly its columns (rows), or,
//   for a delete, lies inside them (the table then shrinks). A horizontal band that starts
//   and edits wholly to the left can also move every table row together, as in Excel 16.
import { MAX_COL, MAX_ROW, type CellRange, rangesIntersect } from '../address';
import type { Table, Worksheet } from '../model';
import { type AxisShift, cellRange, shiftIndex } from './range-math';
import type { Band } from './shift-sheet';

/** The cells a band shift moves or removes, from the shift position on. */
export function bandZone(shift: AxisShift, band: Band): CellRange {
	return shift.axis === 'row'
		? cellRange(shift.at, band.lo, MAX_ROW, band.hi)
		: cellRange(band.lo, shift.at, band.hi, MAX_COL);
}

/** The cells a delete removes: the deleted span across the band. */
export function deletedCells(shift: AxisShift, band: Band): CellRange {
	const last = shift.at - shift.count - 1;
	return shift.axis === 'row'
		? cellRange(shift.at, band.lo, last, band.hi)
		: cellRange(band.lo, shift.at, band.hi, last);
}

/** Whether `range` lies across the band's edge and reaches the cells the shift moves. */
export function tornByBand(shift: AxisShift, band: Band): (range: CellRange) => boolean {
	const zone = bandZone(shift, band);
	const other = shift.axis === 'row' ? 'col' : 'row';
	return (range) =>
		rangesIntersect(range, zone) && (range.start[other] < band.lo || range.end[other] > band.hi);
}

/** Whether `range` lies across the band's edge (it overlaps the band without being inside it). */
export function crossesBand(shift: AxisShift, band: Band): (range: CellRange) => boolean {
	const other = shift.axis === 'row' ? 'col' : 'row';
	return (range) =>
		range.end[other] >= band.lo &&
		range.start[other] <= band.hi &&
		(range.start[other] < band.lo || range.end[other] > band.hi);
}

/** Whether Delete Rows or Shift Up deletes every cell of an AutoFilter header. */
export function deletesFilterHeaderUp(shift: AxisShift, range: CellRange, band?: Band): boolean {
	return (
		shift.axis === 'row' &&
		shift.count < 0 &&
		shiftIndex(range.start.row, shift) === undefined &&
		(!band || (band.lo <= range.start.col && band.hi >= range.end.col))
	);
}

/** Whether Shift right begins after the first filter column and inside the remaining ones. */
export function insertsRightWithinFilterColumns(shift: AxisShift, range: CellRange): boolean {
	return (
		shift.axis === 'col' &&
		shift.count > 0 &&
		shift.at > range.start.col &&
		shift.at <= range.end.col
	);
}

/** How a band shift treats a table it reaches. */
export type TableReach = 'clear' | 'whole' | 'inside' | 'refused';

export function tableReach(table: Table, shift: AxisShift, band: Band): TableReach {
	if (!rangesIntersect(table.range, bandZone(shift, band))) return 'clear';
	const other = shift.axis === 'row' ? 'col' : 'row';
	const { start, end } = table.range;
	if (band.lo === start[other] && band.hi === end[other]) return 'whole';
	// A horizontal edit wholly to the left may move a table without cutting any of its rows.
	if (
		shift.axis === 'col' &&
		band.lo <= start.row &&
		band.hi >= end.row &&
		(shift.count > 0 ? shift.at < start.col : shift.at - shift.count <= start.col)
	)
		return 'whole';
	// A delete lying within the table's data rows (columns); one starting above the data or
	// reaching past the table's last row (column) is refused (Excel would move cells below it).
	if (
		shift.count < 0 &&
		band.lo >= start[other] &&
		band.hi <= end[other] &&
		shift.at > start[shift.axis] &&
		shift.at - shift.count - 1 <= end[shift.axis]
	)
		return 'inside';
	return 'refused';
}

/**
 * Excel deletes across a table's whole width (height) when the band lies inside its columns (rows)
 * below the header: the cells of the other columns move too, and the header names of deleted
 * columns go with them (measured, `__fixtures__/excel-structural-shifts.json`). The band to
 * shift is therefore widened to the table's extent.
 */
export function widenBandForTables(sheet: Worksheet, shift: AxisShift, band: Band): Band {
	const other = shift.axis === 'row' ? 'col' : 'row';
	let { lo, hi } = band;
	for (const table of sheet.tables)
		if (tableReach(table, shift, band) === 'inside') {
			lo = Math.min(lo, table.range.start[other]);
			hi = Math.max(hi, table.range.end[other]);
		}
	return { lo, hi };
}
