import { formatRange, type CellRange } from '../address';
import type { SheetViewFilter, Worksheet } from '../model';
import { UNSUPPORTED_VIEW } from '../named-views';
import { shiftIndex, type AxisShift } from './range-math';

/** Keep both personal views and the saved Default bound to the same data.
 * An unrelated table must never inherit filters from a removed table id. */
export function moveViewFilter(
	sheet: Worksheet,
	tableId: number | undefined,
	old: CellRange,
	next: CellRange | undefined,
	shift?: AxisShift,
): void {
	const oldRef = formatRange(old);
	if (next && oldRef === formatRange(next)) return;
	if (
		sheet.preserved.has('source:lockedSheetViews') ||
		sheet.namedSheetViews?.some((view) => !view.filters)
	)
		throw new Error(UNSUPPORTED_VIEW);
	if (!sheet.namedSheetViews?.length && !sheet.activeNamedView) return;
	const move = (filters: SheetViewFilter[]): boolean => {
		const index = filters.findIndex(
			(filter) =>
				filter.tableId === tableId &&
				(tableId !== undefined || (filter.range && formatRange(filter.range) === oldRef)),
		);
		if (index < 0) return false;
		const filter = filters[index]!;
		if (!next) {
			filters.splice(index, 1);
			return true;
		}
		const width = next.end.col - next.start.col;
		const resized =
			width !== old.end.col - old.start.col || (!shift && next.start.col !== old.start.col);
		if (filter.range) filter.range = structuredClone(next);
		if (filter.sort && next.start.row >= next.end.row) delete filter.sort;
		if (resized) {
			const remap = <T extends { offset: number }>(col: T): T[] => {
				const absolute =
					shift?.axis === 'col'
						? shiftIndex(old.start.col + col.offset, shift)
						: old.start.col + col.offset;
				if (absolute === undefined) return [];
				const offset = absolute - next.start.col;
				return offset < 0 || offset > width ? [] : [{ ...col, offset }];
			};
			filter.columns = filter.columns.flatMap(remap);
			if (filter.sort) {
				filter.sort.levels = filter.sort.levels.flatMap(remap);
				if (!filter.sort.levels.length) delete filter.sort;
			}
		}
		return !!filter.range || resized || !!filter.sort || next.start.row >= next.end.row;
	};
	if (sheet.activeNamedView) move(sheet.activeNamedView.defaults);
	for (const view of sheet.namedSheetViews ?? []) {
		if (!view.filters || !move(view.filters)) continue;
		delete view.sourceXml;
		sheet.namedViewsChanged = true;
	}
}
