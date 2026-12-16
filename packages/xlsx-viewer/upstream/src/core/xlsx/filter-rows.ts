import { compileAutoFilter } from './filter-criteria';
import type { Workbook, Worksheet } from './model';

export { compileAutoFilter, rowMatchesFilter } from './filter-criteria';
export type { FilterEvalOptions } from './filter-criteria';

/** Records a filter result while preserving manual hiding and other row metadata. */
export function setRowFiltered(
	sheet: Worksheet,
	row: number,
	filteredOut: boolean,
	hasCriteria = false,
): void {
	const info = { ...sheet.rowInfo.get(row) };
	const manual = info.manuallyHidden || (info.hidden && !info.filteredOut);
	if (filteredOut) {
		info.hidden = true;
		info.filteredOut = true;
		if (manual) info.manuallyHidden = true;
	} else {
		delete info.filteredOut;
		delete info.manuallyHidden;
		if (manual) {
			info.hidden = true;
			if (hasCriteria) info.filteredOut = false;
		} else delete info.hidden;
	}
	if (Object.keys(info).length) sheet.rowInfo.set(row, info);
	else sheet.rowInfo.delete(row);
}

/** Removes Excel's hidden AutoFilter name on the affected sheet only. */
export function removeFilterDatabaseName(workbook: Workbook, sheetIndex: number): void {
	workbook.definedNames = workbook.definedNames.filter(
		(name) => name.localSheet !== sheetIndex || name.name.toLowerCase() !== '_xlnm._filterdatabase',
	);
}

/** Removing the filter restores rows hidden only by it, retaining manual hiding. */
export function clearFilteredRows(sheet: Worksheet, includesRow = (_row: number) => true): void {
	for (const [row, info] of sheet.rowInfo)
		if ((info.filteredOut !== undefined || info.manuallyHidden !== undefined) && includesRow(row))
			setRowFiltered(sheet, row, false);
}

/**
 * Loaded rows have a combined hidden bit; infer the filter cause from supported criteria.
 * A row's `filteredOut` label is read first: a table filters through its own auto-filter (and a
 * table slicer through the table), so a sheet whose only filters are table filters has no
 * `sheet.autoFilter`. An unlabelled row still needs the sheet auto-filter to infer its state.
 */
export function isFilteredRow(
	workbook: Workbook,
	sheet: Worksheet,
	row: number,
	matches?: (row: number) => boolean,
): boolean {
	const info = sheet.rowInfo.get(row);
	if (info?.filteredOut !== undefined) return info.filteredOut;
	const filter = sheet.autoFilter;
	if (!filter) return false;
	return (
		!!info?.hidden &&
		row > filter.range.start.row &&
		row <= filter.range.end.row &&
		!(matches ?? compileAutoFilter(workbook, sheet, filter))(row)
	);
}

/** Capture loaded filter state so editing a value does not implicitly reapply the filter. */
export function readFilteredRows(workbook: Workbook): void {
	for (const sheet of workbook.sheets) {
		const filter = sheet.autoFilter;
		if (!filter) continue;
		const matches = compileAutoFilter(workbook, sheet, filter);
		for (const [row, info] of sheet.rowInfo)
			if (row > filter.range.start.row && row <= filter.range.end.row && info.hidden)
				info.filteredOut = isFilteredRow(workbook, sheet, row, matches);
	}
}
