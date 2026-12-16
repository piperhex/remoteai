import type { PivotTable } from '../model';
import type { PivotGrid } from './aggregate';
import { pivotMeasures } from './measures';
import { pivotColumnFields, pivotRowFields, pivotValuesIndex } from './axes';
import { pivotDateFormat } from './dates';

/**
 * The format of a label cell showing a date item, by the date's serial, for the date fields on
 * one axis. Excel gives those cells the field's number format (`m/d/yyyy` unless the source
 * column names another); a numeric label of another field rarely shares a serial with a date.
 */
function dateLabelFormats(
	pivot: PivotTable,
	axis: readonly string[],
): ReadonlyMap<number, string> | undefined {
	const fields = axis.filter((name) => pivot.dateFields?.includes(name));
	if (!fields.length) return undefined;
	const formats = new Map<number, string>();
	for (const name of fields) {
		const index = pivot.fields.indexOf(name);
		const code = pivotDateFormat(pivot, name);
		for (const record of pivot.records) {
			const value = record[index];
			if (typeof value === 'number' && !formats.has(value)) formats.set(value, code);
		}
	}
	return formats;
}

/**
 * The number format Excel gives each cell of the laid-out report (measured with its COM model
 * and the `s` styles it saves): every cell of the value body carries its data field's format,
 * subtotals, grand totals, blank intersections and blank rows included; labels and headers
 * keep theirs, except date items, which show in their field's date format. `undefined` means the
 * cell takes no format of its own.
 */
export function pivotCellFormats(
	pivot: PivotTable,
	grid: PivotGrid,
): (row: number, col: number) => string | undefined {
	const measures = pivotMeasures(pivot);
	const rowDates = dateLabelFormats(pivot, pivotRowFields(pivot));
	const columnDates = dateLabelFormats(pivot, pivotColumnFields(pivot));
	const formatted = measures.some((measure) => measure.numberFormat);
	const page = pivot.pageFilter?.field;
	const pageFormat =
		page && pivot.dateFields?.includes(page) ? pivotDateFormat(pivot, page) : undefined;
	if (!formatted && !rowDates && !columnDates && !pageFormat) return () => undefined;
	const first = grid.rowLabelColumns ?? 1;
	const onRows = pivotValuesIndex(pivot) >= 0;
	return (row, col) => {
		if (page && row < 2)
			return row === 0 && col === 1 && typeof grid.values[0]?.[1] === 'number'
				? pageFormat
				: undefined;
		const labels = col < first ? rowDates : row < grid.firstDataRow ? columnDates : undefined;
		if (labels) {
			const value = grid.values[row]?.[col];
			if (typeof value === 'number') return labels.get(value);
		}
		if (!formatted || row < grid.firstDataRow || col < first) return undefined;
		const entry = onRows ? grid.rowEntries?.[row - grid.firstDataRow] : undefined;
		// With Values on rows Excel gives a blank row between groups the first measure's format.
		const measure = onRows
			? (entry?.measure ?? (entry?.type === 'blank' ? 0 : undefined))
			: (col - first) % measures.length;
		return measure === undefined ? undefined : measures[measure]?.numberFormat;
	};
}
