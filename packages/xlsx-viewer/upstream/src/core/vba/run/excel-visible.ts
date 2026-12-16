import { MAX_COL, MAX_ROW, rangeSize, type CellRange } from '../../xlsx/address';
import type { RowInfo } from '../../xlsx/model';
import { MAX_AREAS, unionAreas } from './excel-areas';
import { VbaHostError } from './host-objects';
import type { VbaWorksheetPort } from './office-excel';

type Visibility = ReturnType<NonNullable<VbaWorksheetPort['visibility']>>;
type Span = [number, number];
const MAX_METADATA = 100_000;

/** Turn the sorted indices that differ from the default into inclusive visible spans. */
function spans(changes: number[], last: number, hidden: boolean): Span[] {
	const result: Span[] = [];
	let next = 0;
	for (const at of changes) {
		if (hidden) {
			const prev = result.at(-1);
			if (prev && prev[1] + 1 === at) prev[1] = at;
			else result.push([at, at]);
		} else if (at > next) result.push([next, at - 1]);
		next = at + 1;
	}
	if (!hidden && next <= last) result.push([next, last]);
	return result;
}

const rowHidden = (info: RowInfo) =>
	!!info.hidden || !!info.filteredOut || (info.height !== undefined && info.height <= 0);

function rowSpans({ rowInfo, hiddenByDefault = false }: Visibility): Span[] {
	if (rowInfo.size > MAX_METADATA) throw new VbaHostError(1004);
	const changes: number[] = [];
	for (const [row, info] of rowInfo) {
		if (!Number.isInteger(row) || row < 0 || row > MAX_ROW) throw new VbaHostError(1004);
		if (rowHidden(info) !== hiddenByDefault) changes.push(row);
	}
	return spans(
		changes.sort((a, b) => a - b),
		MAX_ROW,
		hiddenByDefault,
	);
}

function colSpans({ columns }: Visibility): Span[] {
	if (!columns.length) return [[0, MAX_COL]];
	// Later column definitions override overlapping earlier ones, as in the grid.
	const hidden = new Uint8Array(MAX_COL + 1);
	let budget = MAX_METADATA;
	for (const { min, max, width, hidden: hide } of columns) {
		if (!Number.isInteger(min) || !Number.isInteger(max) || min < 0 || max > MAX_COL || max < min)
			throw new VbaHostError(1004);
		budget -= max - min + 1;
		if (budget < 0) throw new VbaHostError(1004);
		hidden.fill(hide || (width !== undefined && width <= 0) ? 1 : 0, min, max + 1);
	}
	const changes: number[] = [];
	for (let c = hidden.indexOf(1); c !== -1; c = hidden.indexOf(1, c + 1)) changes.push(c);
	return spans(changes, MAX_COL, false);
}

/** Binary search avoids rescanning every hidden row for each input area. */
function intersect(spans: Span[], first: number, last: number): Span[] {
	let lo = 0,
		hi = spans.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (spans[mid]![1] < first) lo = mid + 1;
		else hi = mid;
	}
	const result: Span[] = [];
	for (let i = lo; i < spans.length; i++) {
		const [a, b] = spans[i]!;
		if (a > last) break;
		if (result.length >= MAX_AREAS) throw new VbaHostError(1004);
		result.push([Math.max(first, a), Math.min(last, b)]);
	}
	return result;
}

/** Visible cells are a geometric selection, including cells outside UsedRange.
 * Large references remain symbolic. Reading or editing them still checks the cell budget. */
export function visibleCells(sheet: VbaWorksheetPort, areas: readonly CellRange[]): CellRange[] {
	if (!sheet.visibility) throw new VbaHostError(438);
	const view = sheet.visibility();
	const rows = rowSpans(view);
	const cols = colSpans(view);
	if (
		rows.length === 1 &&
		cols.length === 1 &&
		rows[0]![1] - rows[0]![0] === MAX_ROW &&
		cols[0]![1] - cols[0]![0] === MAX_COL
	)
		return [...areas];
	// With hidden rows or columns Excel expands a one-cell request to the full grid.
	const search =
		areas.length === 1 && rangeSize(areas[0]!) === 1
			? [{ start: { row: 0, col: 0 }, end: { row: MAX_ROW, col: MAX_COL } }]
			: areas;
	const result: CellRange[] = [];
	for (const { start, end } of search) {
		const visibleCols = intersect(cols, start.col, end.col);
		if (!visibleCols.length) continue;
		for (const [top, bottom] of intersect(rows, start.row, end.row))
			for (const [left, right] of visibleCols) {
				if (result.length >= MAX_AREAS) throw new VbaHostError(1004);
				result.push({ start: { row: top, col: left }, end: { row: bottom, col: right } });
			}
	}
	if (!result.length) throw new VbaHostError(1004, 'No cells were found.');
	return unionAreas(result);
}
