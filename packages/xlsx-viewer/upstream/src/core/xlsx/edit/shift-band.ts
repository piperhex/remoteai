import { rangesIntersect } from '../address';
import { hasFilterCriteria } from '../filter-menu';
import { removeFilterDatabaseName } from '../filter-rows';
import type { Workbook, Worksheet } from '../model';
import { shiftFormulaInBand } from './band-formulas';
import { assertInsertFits } from './insert-guard';
import type { AxisShift } from './range-math';
import { capturePristine } from './band-rule-anchors';
import { rewriteFormulas } from './shift-formulas';
import { rebaseRulesForDeletion } from './shift-rule-anchors';
import {
	bandZone,
	crossesBand,
	insertsRightWithinFilterColumns,
	tableReach,
	tornByBand,
} from './band-guards';
import { type Band, shiftSheetContent } from './shift-sheet';
import { shiftTableReferences } from './shift-table-references';

/** Whether a cell band is blocked by a worksheet or table filter. */
export function refusesFilterShift(sheet: Worksheet, shift: AxisShift, band: Band): boolean {
	// Unlike worksheet AutoFilter, a filtered table only blocks a vertical band that reaches it.
	if (shift.axis === 'row' && sheet.tables.length) {
		const zone = bandZone(shift, band);
		if (
			sheet.tables.some(
				(table) =>
					table.headerRow &&
					rangesIntersect(table.range, zone) &&
					table.columns.some((column) => column.filter || column.hasOpaqueFilterCriteria),
			)
		)
			return true;
	}
	const filter = sheet.autoFilter;
	if (!filter) return false;
	// Excel refuses Insert Cells anywhere on the sheet while criteria are active,
	// including when every row matches. Whole-axis inserts bypass this check.
	if (shift.count > 0 && filter.columns?.some(hasFilterCriteria)) return true;
	if (shift.axis === 'col') {
		if (shift.count < 0) return false;
		// To the left of, or at, the first filter column, a right shift may move the filter,
		// but only when it moves all its rows together. Bands outside the filter remain free.
		if (shift.at <= filter.range.start.col) return crossesBand(shift, band)(filter.range);
		return (
			band.lo === filter.range.start.row && insertsRightWithinFilterColumns(shift, filter.range)
		);
	}
	// Inserting at or above the header, or deleting cells strictly above it, must move
	// every filter column together. A delete touching the header follows a different rule.
	const header = filter.range.start.row;
	const movesHeader = shift.count > 0 ? shift.at <= header : shift.at - shift.count <= header;
	return movesHeader && crossesBand(shift, band)(filter.range);
}

/** Enforces Excel's table and AutoFilter restrictions before mutating the sheet. */
export function assertBandIntact(sheet: Worksheet, shift: AxisShift, band: Band): void {
	if (refusesFilterShift(sheet, shift, band))
		throw new Error(
			'Cannot shift cells: this would change a filtered range. Remove AutoFilters first.',
		);
	if (sheet.tables.some((t) => tableReach(t, shift, band) === 'refused'))
		throw new Error('Cannot shift cells: a table would be split.');
}

export function applyBandShift(
	workbook: Workbook,
	sheet: Worksheet,
	shift: AxisShift,
	band: Band,
): void {
	shiftTableReferences(workbook, sheet, shift, band);
	rebaseRulesForDeletion(sheet, shift, band);
	const pristine = capturePristine(sheet, shift, band);
	rewriteFormulas(workbook, (formula, formulaSheet) =>
		shiftFormulaInBand(formula, formulaSheet, sheet.name, shift, band),
	);
	if (shiftSheetContent(sheet, shift, band, pristine))
		removeFilterDatabaseName(workbook, workbook.sheets.indexOf(sheet));
}

/** A table edit owns exactly its columns. It cannot widen the band,
 * unmerge a neighbouring cell or skip filtered rows like a selection edit. */
export function shiftTableCells(
	workbook: Workbook,
	sheet: Worksheet,
	shift: AxisShift,
	band: Band,
): void {
	assertBandIntact(sheet, shift, band);
	assertInsertFits(sheet, shift, band);
	if (sheet.merges.some(tornByBand(shift, band)))
		throw new Error('Cannot shift cells: a merged cell would be split.');
	applyBandShift(workbook, sheet, shift, band);
}
