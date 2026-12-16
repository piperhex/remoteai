import { rangeSize, type CellRange } from '../../xlsx/address';
import { visibleCells } from './excel-visible';
import type { CellValue } from '../../xlsx/model';
import { boundedAreas, intersectArea, MAX_AREAS, unionAreas } from './excel-areas';
import { VbaHostError } from './host-objects';
import { officeIndex } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireValue } from './wire';

export const specialCellConstants = {
	xlCellTypeConstants: 2,
	xlCellTypeFormulas: -4123,
	xlCellTypeBlanks: 4,
	xlCellTypeLastCell: 11,
	xlCellTypeVisible: 12,
	xlNumbers: 1,
	xlTextValues: 2,
	xlLogical: 4,
	xlErrors: 16,
};

const { xlCellTypeConstants, xlCellTypeFormulas, xlCellTypeBlanks, xlCellTypeLastCell } =
	specialCellConstants;

function valueFlag(value: CellValue): number {
	switch (typeof value) {
		case 'number':
			return specialCellConstants.xlNumbers;
		case 'string':
			return specialCellConstants.xlTextValues;
		case 'boolean':
			return specialCellConstants.xlLogical;
		default:
			return value === null ? 0 : specialCellConstants.xlErrors;
	}
}

/** Coalesce horizontal runs on consecutive rows before applying the area limit. */
function matchingAreas(
	areas: readonly CellRange[],
	match: (row: number, col: number) => boolean,
): CellRange[] {
	const result: CellRange[] = [];
	for (const { start, end } of areas) {
		const runs = new Map<number, CellRange>();
		for (let row = start.row; row <= end.row; row++) {
			let first = -1;
			for (let col = start.col; col <= end.col + 1; col++) {
				if (col <= end.col && match(row, col)) {
					if (first < 0) first = col;
					continue;
				}
				if (first < 0) continue;
				const above = runs.get(first);
				if (above && above.end.col === col - 1 && above.end.row === row - 1) {
					above.end.row = row;
				} else {
					if (result.length >= MAX_AREAS) throw new VbaHostError(1004);
					const part = { start: { row, col: first }, end: { row, col: col - 1 } };
					runs.set(first, part);
					result.push(part);
				}
				first = -1;
			}
		}
	}
	if (!result.length) throw new VbaHostError(1004, 'No cells were found.');
	return unionAreas(result);
}

/** SpecialCells returns ordinary editable ranges. Clip grid-sized requests before reading cells. */
export function specialCells(
	sheet: VbaWorksheetPort,
	areas: readonly CellRange[],
	[type, filter]: readonly VbaWireValue[],
): CellRange[] {
	const kind = officeIndex(type);
	if (kind === specialCellConstants.xlCellTypeVisible) return visibleCells(sheet, areas);
	const used = sheet.usedRange?.();
	if (kind === xlCellTypeLastCell) {
		if (!sheet.usedRange) throw new VbaHostError(438);
		const last = used?.end ?? { row: 0, col: 0 };
		return [{ start: last, end: last }];
	}
	if (![xlCellTypeConstants, xlCellTypeFormulas, xlCellTypeBlanks].includes(kind))
		throw new VbaHostError(1004);
	if (!sheet.formula) throw new VbaHostError(438);
	const formula = sheet.formula.bind(sheet);
	const mask =
		kind === xlCellTypeBlanks || !filter || filter.t === 'missing'
			? undefined
			: officeIndex(filter);
	// A single-cell call searches the sheet. Blanks include the leading
	// unused rows and columns between A1 and the last used cell.
	const all = areas.length === 1 && rangeSize(areas[0]!) === 1;
	if (all && !sheet.usedRange) throw new VbaHostError(438);
	if (sheet.usedRange && !used) throw new VbaHostError(1004, 'No cells were found.');
	const extent =
		used && kind === xlCellTypeBlanks ? { start: { row: 0, col: 0 }, end: used.end } : used;
	const search = extent
		? all
			? [extent]
			: areas.flatMap((area) => intersectArea(area, extent) ?? [])
		: areas;
	boundedAreas(search);
	return matchingAreas(search, (row, col) => {
		const expression = formula(row, col) !== undefined;
		if (kind === xlCellTypeBlanks) return !expression && sheet.read(row, col) === null;
		if (expression !== (kind === xlCellTypeFormulas)) return false;
		if (expression && mask === undefined) return true;
		const flag = valueFlag(sheet.read(row, col));
		return mask === undefined ? flag !== 0 : (flag & mask) !== 0;
	});
}
