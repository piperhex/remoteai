import { MAX_COL, MAX_ROW, type CellRange, rangesIntersect } from '../address';
import { isEmptyCell } from '../cells';
import { pivotRegions } from '../pivot/regions';
import type { Worksheet } from '../model';
import { normalizeColumns } from './columns';
import type { AxisShift } from './range-math';
import { cellRange } from './range-math';
import type { Band } from './shift-sheet';
import { hasPreservedOverflow } from './shift-preserved';

/** Refuses an insertion that would discard cells or clip positioned metadata at the grid edge. */
export function assertInsertFits(sheet: Worksheet, shift: AxisShift, band?: Band): void {
	// Preflight before a shift snapshot: inverse restoration assumes cells already moved.
	for (const pivot of pivotRegions(sheet)) {
		const start = pivot.location.start[shift.axis];
		const end = pivot.location.end[shift.axis];
		const other = shift.axis === 'row' ? 'col' : 'row';
		if (band && (band.hi < pivot.location.start[other] || band.lo > pivot.location.end[other]))
			continue;
		const partial =
			band && (band.lo > pivot.location.start[other] || band.hi < pivot.location.end[other]);
		const overlap =
			shift.count > 0
				? shift.at > start && shift.at <= end
				: shift.at <= end && shift.at - shift.count > start;
		const max = shift.axis === 'row' ? MAX_ROW : MAX_COL;
		if (
			overlap ||
			(partial && shift.at <= end) ||
			(shift.count > 0 && shift.at <= start && end + shift.count > max)
		)
			throw new Error('Cannot move or remove part of a PivotTable. Delete the PivotTable first.');
	}
	if (shift.count <= 0) return;
	const max = shift.axis === 'row' ? MAX_ROW : MAX_COL;
	if (shift.at + shift.count > max + 1)
		throw new RangeError('The insert area extends beyond the sheet.');
	const first = max - shift.count + 1;
	const lost =
		shift.axis === 'row'
			? cellRange(first, band?.lo ?? 0, MAX_ROW, band?.hi ?? MAX_COL)
			: cellRange(band?.lo ?? 0, first, band?.hi ?? MAX_ROW, MAX_COL);
	const other = shift.axis === 'row' ? 'col' : 'row';
	/**
	 * A validation, conditional format, filter or print-area range is lost only when `shiftSpan`
	 * drops it: it starts in the rows or columns that fall off the grid, and the same band rule
	 * used by the shift moves it. A range that merely reaches the edge (a whole-column or
	 * whole-row rule such as B:B) is clamped and kept, and no cell sits there, so it must not
	 * block the insert.
	 */
	const clipped = (range: CellRange): boolean =>
		(!band || (range.start[other] >= band.lo && range.end[other] <= band.hi)) &&
		range.start[shift.axis] >= first;
	/** Uses the shared, translated insertion error for every kind of boundary content. */
	const fail = (): never => {
		throw new Error('Cannot insert cells: non-empty cells would be pushed off the sheet.');
	};
	for (const [row, cells] of sheet.rows) {
		if (row < lost.start.row || row > lost.end.row) continue;
		for (const [col, cell] of cells)
			if (
				col >= lost.start.col &&
				col <= lost.end.col &&
				(!isEmptyCell(cell) || cell.cellMetadata !== undefined || cell.valueMetadata !== undefined)
			)
				fail();
	}
	if (
		sheet.comments.some((c) => rangesIntersect(cellRange(c.address.row, c.address.col), lost)) ||
		sheet.hyperlinks.some((h) => rangesIntersect(h.range, lost)) ||
		sheet.merges.some((m) => rangesIntersect(m, lost)) ||
		sheet.tables.some((t) => rangesIntersect(t.range, lost)) ||
		sheet.dataValidations.some((rule) => rule.ranges.some(clipped)) ||
		sheet.conditionalFormats.some((format) => format.ranges.some(clipped)) ||
		sheet.ignoredErrors?.some((rule) => rule.ranges.some(clipped)) ||
		(sheet.autoFilter !== undefined && clipped(sheet.autoFilter.range)) ||
		(sheet.pageSetup?.printArea !== undefined && clipped(sheet.pageSetup.printArea)) ||
		hasPreservedOverflow(sheet, shift, clipped, !!band)
	)
		fail();
	for (const { anchor } of sheet.drawings) {
		if (band && (anchor.from[other] < band.lo || anchor.from[other] > band.hi)) continue;
		if (anchor.from[shift.axis] >= first || (anchor.to && anchor.to[shift.axis] >= first)) fail();
	}
	// Cell-band shifts do not move row heights or column widths.
	if (band) return;
	if (shift.axis === 'row') {
		for (const [row, info] of sheet.rowInfo) if (row >= first && Object.keys(info).length) fail();
	} else {
		// A clipped span keeps its formatting on the surviving columns.
		if (normalizeColumns(sheet.columns).some((c) => c.min >= first)) fail();
	}
}
