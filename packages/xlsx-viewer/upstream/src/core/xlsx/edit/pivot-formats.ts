import type { PivotTable, Workbook } from '../model';
import type { CellRange } from '../address';
import { pivotGrid, type PivotGrid } from '../pivot/aggregate';
import { pivotCellFormats } from '../pivot/cell-formats';
import { styleAt } from '../styles';
import { stylePatcher } from './format';

export interface PivotFormatter {
	/** The style of a cell of the new report: its data field's format, or General if it had one only from the old layout. */
	place(styleId: number | undefined, gridRow: number, gridCol: number): number | undefined;
	/** The style of a cell of the old report that is cleared: General when the old layout gave it its format. */
	release(styleId: number, row: number, col: number): number;
}

/**
 * Number formats of a report's cells across a refresh, as Excel keeps them: a body cell takes its
 * data field's format, a cell the old layout gave a format to (and that still shows exactly that
 * format) returns to General when it is no longer formatted by the report, and a format the user
 * set by hand is never touched.
 */
export function pivotFormatter(
	workbook: Workbook,
	pivot: PivotTable,
	grid: PivotGrid,
	location: CellRange,
	old?: PivotTable,
): PivotFormatter {
	const formatOf = pivotCellFormats(pivot, grid);
	const given = new Map<string, string>();
	if (old) {
		try {
			const oldGrid = pivotGrid(old);
			const oldFormat = pivotCellFormats(old, oldGrid);
			oldGrid.values.forEach((line, row) =>
				line.forEach((_value, col) => {
					const code = oldFormat(row, col);
					if (code && code !== 'General')
						given.set(`${old.location.start.row + row}:${old.location.start.col + col}`, code);
				}),
			);
		} catch {
			// An old layout that cannot be recomputed gave no formats to take back.
		}
	}
	const patchers = new Map<string, (id: number | undefined) => number>();
	const patch = (id: number | undefined, numFmt: string) => {
		let one = patchers.get(numFmt);
		if (!one) patchers.set(numFmt, (one = stylePatcher(workbook, { numFmt })));
		return one(id);
	};
	const taken = (id: number | undefined, row: number, col: number) =>
		id !== undefined && given.get(`${row}:${col}`) === styleAt(workbook, id).numFmt;
	return {
		place(styleId, gridRow, gridCol) {
			const row = location.start.row + gridRow;
			const col = location.start.col + gridCol;
			const numFmt = formatOf(gridRow, gridCol);
			if (numFmt === undefined)
				return taken(styleId, row, col) ? patch(styleId, 'General') : styleId;
			return numFmt === 'General' && styleAt(workbook, styleId).numFmt === 'General'
				? styleId
				: patch(styleId, numFmt);
		},
		release: (styleId, row, col) =>
			taken(styleId, row, col) ? patch(styleId, 'General') : styleId,
	};
}
