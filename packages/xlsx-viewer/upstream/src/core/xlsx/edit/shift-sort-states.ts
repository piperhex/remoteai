// Moves the saved sorts (`sortState`) of a sheet, its auto-filter and its tables for a row or
// column insert or delete, so Data > Reapply keeps reading the columns the sort was made on.
// Measured against Excel (`__fixtures__/excel-structural-shifts.json`): every reference of the
// state moves like a range; a level whose column was deleted is dropped; a state left without
// levels, or whose data rows were all deleted, is dropped. Insert cells and Delete cells move a
// state only when the band covers its whole range, header row included (measured; a band over the
// data rows alone, or one cutting the columns, leaves it where it is).
//
// Excel reopening a file moves the data range as a plain range, which is what this does. It does
// not mirror two quirks: inside the session that made the sort, Excel keeps the header with the
// data (deleting the header row leaves the range starting at the first data row), and after a
// reopen it writes the first level's reference including the header row. Neither changes the
// columns Reapply sorts by.
import type { CellRange } from '../address';
import type { Worksheet } from '../model';
import type { SortState } from '../model-sort';

type MoveRange = (range: CellRange) => CellRange | undefined;

/** The state after the shift, or undefined when it no longer applies. */
export function shiftSortState(state: SortState, moveRange: MoveRange): SortState | undefined {
	const range = moveRange(state.range);
	if (!range) return undefined;
	const conditions = state.conditions.flatMap((condition) => {
		const ref = moveRange(condition.ref);
		return ref ? [{ ...condition, ref }] : [];
	});
	return conditions.length ? { ...state, range, conditions } : undefined;
}

/**
 * Moves the sort states a sheet holds: its own, its auto-filter's and its tables'. With `covers`
 * (Insert cells / Delete cells) only the states it accepts move; the others stay as they are.
 */
export function shiftSortStates(
	sheet: Worksheet,
	moveRange: MoveRange,
	covers: (range: CellRange) => boolean = () => true,
): void {
	const apply = (state: SortState): SortState | undefined =>
		covers(state.range) ? shiftSortState(state, moveRange) : state;
	if (sheet.sortState) {
		const next = apply(sheet.sortState);
		if (next) sheet.sortState = next;
		else delete sheet.sortState;
	}
	const filter = sheet.autoFilter;
	if (filter?.sortState) {
		const next = apply(filter.sortState);
		if (next) filter.sortState = next;
		else delete filter.sortState;
	}
	for (const table of sheet.tables) {
		if (!table.sortState) continue;
		const next = apply(table.sortState);
		if (next) table.sortState = next;
		else delete table.sortState;
	}
}
