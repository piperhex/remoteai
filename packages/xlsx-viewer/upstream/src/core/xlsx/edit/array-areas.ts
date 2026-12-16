import { MAX_COL, MAX_ROW, normalizeRange, rangeContains, type CellRange } from '../address';
import { AreaIndex } from '../formula/area-index';
import type { Workbook, Worksheet } from '../model';
import type { HistoryEntry } from './history';
import type { AxisShift } from './range-math';
import type { Band } from './shift-sheet';
import { bandZone } from './band-guards';

export const ARRAY_PART_ERROR = 'Cannot change part of an array.';

/** Structural edits can move or delete the entire array, never split it,
 * insert into its interior or truncate it at the worksheet boundary. */
export function requireArrayShift(range: CellRange, shift: AxisShift, band?: Band): void {
	const { axis, at, count } = shift;
	const other = axis === 'row' ? 'col' : 'row';
	const { start, end } = range;
	if (end[axis] < at || (band && (band.hi < start[other] || band.lo > end[other]))) return;
	if (start[axis] < at || (band && (band.lo > start[other] || band.hi < end[other])))
		throw new Error(ARRAY_PART_ERROR);
	if (count < 0 && start[axis] < at - count && end[axis] >= at - count)
		throw new Error(ARRAY_PART_ERROR);
	if (count > 0 && end[axis] + count > (axis === 'row' ? MAX_ROW : MAX_COL))
		throw new Error(ARRAY_PART_ERROR);
}

/** A legacy array has one formula at its anchor. Even a blank, unstored cell
 * in the rest of the rectangle belongs to that formula. Dynamic spill ranges
 * have a separate lifecycle and the user can edit their anchor on its own. */
export class ArrayAreas {
	private indexes = new WeakMap<Worksheet, AreaIndex<CellRange>>();

	constructor(private readonly workbook: Workbook) {}

	intersect(sheet: number, area: CellRange): CellRange[] {
		const target = this.workbook.sheets[sheet];
		if (!target) return [];
		let index = this.indexes.get(target);
		if (!index) {
			index = new AreaIndex<CellRange>();
			for (const row of target.rows.values())
				for (const cell of row.values()) {
					if (!cell.arrayRange || cell.dynamicArray) continue;
					const range = normalizeRange(cell.arrayRange);
					index.add({ sheet: 0, range }, range);
				}
			this.indexes.set(target, index);
		}
		const out: CellRange[] = [];
		index.dependents(0, normalizeRange(area), out);
		return out;
	}

	requireWhole(sheet: number, area: CellRange): void {
		const target = normalizeRange(area);
		for (const range of this.intersect(sheet, target))
			if (!rangeContains(target, range.start) || !rangeContains(target, range.end))
				throw new Error(ARRAY_PART_ERROR);
	}

	requireShift(sheet: number, shift: AxisShift, band?: Band): void {
		const zone = bandZone(shift, band ?? { lo: 0, hi: shift.axis === 'row' ? MAX_COL : MAX_ROW });
		for (const range of this.intersect(sheet, zone)) requireArrayShift(range, shift, band);
	}

	/** Ordinary value edits leave the index usable. Only an anchor change
	 * or a structural rewrite can change which cells belong to an array. */
	changed({ before, after }: HistoryEntry): void {
		if (before.kind === 'cells' && after.kind === 'cells') {
			const target = this.workbook.sheets[before.sheet];
			if (
				target &&
				this.indexes.has(target) &&
				(before.cells.some(([, , cell]) => cell.arrayRange) ||
					after.cells.some(([, , cell]) => cell.arrayRange))
			)
				this.indexes.delete(target);
		} else if (
			before.kind === 'sheet' ||
			before.kind === 'workbook' ||
			before.kind === 'shift' ||
			before.kind === 'refs' ||
			before.kind === 'sheetList'
		)
			this.clear();
	}

	clear(): void {
		this.indexes = new WeakMap();
	}
}
