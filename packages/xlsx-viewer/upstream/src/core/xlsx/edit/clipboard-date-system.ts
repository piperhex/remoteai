// A copied date keeps its calendar date when the target workbook uses the
// other date system (1900 or 1904), instead of keeping the source workbook's serial.
import { dateTimeParts } from '../numfmt/format';
import type { ClipboardCell, ClipboardCells } from './types';

/** Days between the two systems: the 1904 epoch is 1,462 days after the 1900 one. */
export const DATE_SYSTEM_DAYS = 1462;

/**
 * The serial of the same calendar date in the other system, or `undefined` when the date does not
 * exist there, including the 1900 system's serial-zero day. Callers pass only calendar-formatted
 * values, never plain numbers or time-only formats.
 */
export function shiftDateSerial(serial: number, fromDate1904: boolean): number | undefined {
	if (fromDate1904) return serial + DATE_SYSTEM_DAYS;
	const shifted = serial - DATE_SYSTEM_DAYS;
	return shifted >= 0 ? shifted : undefined;
}

/** True when `numFmt` shows a calendar date for `value` (a time-only or General cell is not one). */
export function isDateValue(numFmt: string | undefined, value: number): boolean {
	return !!numFmt && dateTimeParts(numFmt, value)?.date === true;
}

/**
 * A copy of `cell` for a workbook whose date system is not the source's. Only a number the cell's
 * own format shows as a date moves; a date with no counterpart in the target becomes its display
 * text. The input is never changed (a payload can be pasted again).
 */
export function convertCellDateSystem(cell: ClipboardCell, fromDate1904: boolean): ClipboardCell {
	if (typeof cell.value !== 'number' || !isDateValue(cell.style?.numFmt, cell.value)) return cell;
	const shifted = shiftDateSerial(cell.value, fromDate1904);
	return { ...cell, value: shifted ?? cell.text };
}

const converted = new WeakMap<ClipboardCells, { to: boolean; cells: ClipboardCells }>();

/**
 * `cells` for a target workbook with date system `toDate1904`. Returns `cells` itself when the
 * systems match or the source system is unknown (text pasted from outside, older payloads).
 */
export function cellsForDateSystem(cells: ClipboardCells, toDate1904: boolean): ClipboardCells {
	const from = cells.date1904;
	if (from === undefined || from === toDate1904) return cells;
	const cached = converted.get(cells);
	if (cached?.to === toDate1904) return cached.cells;
	const data = cells.data.map((row) =>
		row.map((cell) => (cell ? convertCellDateSystem(cell, from) : cell)),
	);
	const result: ClipboardCells = { ...cells, data, date1904: toDate1904 };
	converted.set(cells, { to: toDate1904, cells: result });
	return result;
}
