import { MAX_COL, MAX_ROW, rangesIntersect, type CellRange } from '../address';
import { forEachCellInRange } from '../cells';
import { isSpilledCell } from '../formula/spill';
import type { Worksheet } from '../model';
import { intersectsPivot } from '../pivot/regions';
import type { QueryTarget } from '../links/query-targets';
import { bandZone } from './band-guards';
import { shiftTableCells } from './shift-band';
import type { EditContext } from './context';
import { shiftRange, type AxisShift } from './range-math';
import { relocateTotals } from './table-rows';
import { applyAxisShift } from './structure';

export interface QueryResize {
	target: QueryTarget;
	next: CellRange;
}

/** Move the old totals row with the cells below it. Never clear it as
 * unused data, even when the provider returns no records. */
function movement({ target, next }: QueryResize): AxisShift | undefined {
	const count = next.end.row - target.range.end.row;
	if (
		!count ||
		target.growShrink === 'overwriteClear' ||
		(count < 0 && target.growShrink === 'insertClear')
	)
		return;
	const at = Math.min(next.end.row, target.range.end.row) + (target.table?.totalsRow ? 0 : 1);
	return { axis: 'row', at, count };
}

export function needsQueryShift(plan: QueryResize): boolean {
	return !!movement(plan);
}

export function movesTotals({ target, next }: QueryResize): boolean {
	return !!target.table?.totalsRow && next.end.row !== target.range.end.row;
}

const refuse = (): never => {
	throw new Error('This query table cannot be refreshed.');
};

/** Do not fill adjacent formulas into another result, including empty cells it owns. */
export function guardQueryFill(
	ctx: EditContext,
	sheet: Worksheet,
	plan: QueryResize,
	others: readonly QueryResize[],
	range: CellRange,
): void {
	if (
		range.end.col > MAX_COL ||
		ctx.arrays?.intersect(plan.target.sheet, range).length ||
		sheet.tables.some((table) => rangesIntersect(table.range, range)) ||
		sheet.dataTables?.some((data) => rangesIntersect(data.ref, range)) ||
		sheet.merges.some((merge) => rangesIntersect(merge, range)) ||
		intersectsPivot(sheet, range) ||
		others.some(
			(other) =>
				other !== plan &&
				other.target.sheet === plan.target.sheet &&
				rangesIntersect(other.next, range),
		)
	)
		refuse();
}

/** Refresh lower results first so a shift can move a finished result with
 * its table or defined name. No partially moved query range is admissible. */
export function makeQuerySpace(
	ctx: EditContext,
	plan: QueryResize,
	others: readonly QueryResize[],
): void {
	const { target, next } = plan;
	const sheet = ctx.workbook.sheets[target.sheet]!;
	const shift = movement(plan);
	if (
		next.end.row > MAX_ROW ||
		sheet.protection?.sheet ||
		sheet.activeNamedView ||
		ctx.arrays?.intersect(target.sheet, target.range).length ||
		(!shift && ctx.arrays?.intersect(target.sheet, next).length) ||
		intersectsPivot(sheet, target.range) ||
		sheet.dataTables?.some((data) => rangesIntersect(data.ref, target.range)) ||
		sheet.tables.some(
			(table) => table.id !== target.table?.id && rangesIntersect(table.range, target.range),
		) ||
		sheet.merges.some((merge) => rangesIntersect(merge, target.range))
	)
		refuse();
	forEachCellInRange(sheet, target.range, (cell) => {
		if (cell.arrayRange || isSpilledCell(cell) || cell.dynamicArray) refuse();
	});
	const whole = target.growShrink === 'insertClear';
	const band = { lo: next.start.col, hi: next.end.col };
	const zone = shift && bandZone(shift, band);
	for (const other of others) {
		if (other === plan || target.sheet !== other.target.sheet) continue;
		const range = other.next;
		if (rangesIntersect(range, target.range)) refuse();
		if (!shift || (!whole && zone && !rangesIntersect(zone, range))) {
			if (rangesIntersect(range, next)) refuse();
			continue;
		}
		if (range.end.row < shift.at) continue;
		if (
			range.start.row < shift.at ||
			(!whole && (range.start.col < band.lo || range.end.col > band.hi))
		)
			refuse();
		if (range.end.row + shift.count > MAX_ROW) refuse();
		other.next = shiftRange(range, shift) ?? refuse();
	}
	if (!shift) {
		if (
			intersectsPivot(sheet, next) ||
			sheet.dataTables?.some((data) => rangesIntersect(data.ref, next)) ||
			sheet.tables.some((t) => t.id !== target.table?.id && rangesIntersect(next, t.range)) ||
			sheet.merges.some((merge) => rangesIntersect(merge, next))
		)
			refuse();
		if (movesTotals(plan)) relocateTotals(ctx.workbook, sheet, target.range, next, refuse);
		return;
	}
	if (whole) {
		if (
			sheet.tables.some(
				(table) =>
					table.id !== target.table?.id &&
					table.range.start.row < shift.at &&
					table.range.end.row >= shift.at,
			)
		)
			refuse();
		applyAxisShift(ctx, sheet, shift);
	} else shiftTableCells(ctx.workbook, sheet, shift, band);
	// A single refresh may shift several query results before the history step closes.
	ctx.arrays?.clear();
}
