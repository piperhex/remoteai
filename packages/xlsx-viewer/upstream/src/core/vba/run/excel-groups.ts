import { type CellRange, rangeContains } from '../../xlsx/address';
import { VbaHostError } from './host-objects';
import { officeIndex } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireValue } from './wire';
import { requireBoundedCells } from './excel-values';

type Group = 'array' | 'merge';

function members(sheet: VbaWorksheetPort, range: CellRange, kind: Group) {
	if (!sheet.groups) throw new VbaHostError(438);
	return sheet.groups(range, kind);
}

export function containingGroup(sheet: VbaWorksheetPort, area: CellRange, kind: Group) {
	const { start, end } = area;
	if (start.row !== end.row || start.col !== end.col) throw new VbaHostError(1004);
	const matches = members(sheet, area, kind);
	if (matches.length > 1 || (matches[0] && !rangeContains(matches[0], start)))
		throw new VbaHostError(1004);
	return matches[0] ?? area;
}

/** Merge and legacy array rectangles do not overlap within their own group.
 * Count only the cells inside the requested range, including blank results. */
export function groupProperty(sheet: VbaWorksheetPort, area: CellRange, kind: Group): VbaWireValue {
	requireBoundedCells(area);
	const { start, end } = area;
	let count = 0;
	for (const group of members(sheet, area, kind)) {
		const rows = Math.min(group.end.row, end.row) - Math.max(group.start.row, start.row) + 1;
		const cols = Math.min(group.end.col, end.col) - Math.max(group.start.col, start.col) + 1;
		if (rows > 0 && cols > 0) count += rows * cols;
	}
	if (!count) return { t: 'boolean', v: false };
	if (count === (end.row - start.row + 1) * (end.col - start.col + 1))
		return { t: 'boolean', v: true };
	return { t: 'null' };
}

export function excelFlag(value: VbaWireValue | undefined) {
	if (!value || value.t === 'missing' || value.t === 'empty') return false;
	return value.t === 'boolean' ? value.v : officeIndex(value) !== 0;
}

export function setMerge(sheet: VbaWorksheetPort, area: CellRange, merge: boolean, across = false) {
	requireBoundedCells(area);
	if (!sheet.merge) throw new VbaHostError(438);
	sheet.merge(area, merge ? (across ? 'across' : 'merge') : 'unmerge');
}

export function setNumberFormat(sheet: VbaWorksheetPort, area: CellRange, value: VbaWireValue) {
	requireBoundedCells(area);
	if (!sheet.setNumberFormat) throw new VbaHostError(438);
	if (
		value.t !== 'string' ||
		!value.v ||
		value.v.length > 255 ||
		Array.from(value.v).some((c) => c.charCodeAt(0) < 32)
	)
		throw new VbaHostError(1004);
	sheet.setNumberFormat(area, value.v);
}
