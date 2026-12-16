import { formatRange, rangeContains, rangesIntersect, type CellRange } from '../address';
import { forEachCellInRange } from '../cells';
import type { SheetViewFilter, SheetViewOrder, Worksheet } from '../model';
import { reorderViewRows, UNSUPPORTED_VIEW } from '../named-views';
import { tableFilterBounds } from '../slicer/table-filter';
import { intersectsPivot } from '../pivot/regions';
import { isSpilledCell } from './deps';
import { compareProbes, listLookup, probeCell, type SortKey, type SortOptions } from './sort-keys';
import type { EditScope } from './history';

type Sort = NonNullable<SheetViewFilter['sort']>;
type Region = { range: CellRange; sort: Sort };

function ownerRange(sheet: Worksheet, filter: SheetViewFilter) {
	if (filter.tableId === undefined) return sheet.autoFilter?.range;
	const table = sheet.tables.find((entry) => entry.id === filter.tableId);
	if (table?.headerRow) return tableFilterBounds(table);
	return undefined;
}

export function viewSortRegions(sheet: Worksheet, filters: SheetViewFilter[]): Region[] {
	const regions: Region[] = [];
	let budget = 500_000;
	for (const filter of filters) {
		if (!filter.sort) continue;
		const owner = ownerRange(sheet, filter);
		if (!owner || owner.start.row >= owner.end.row) throw new Error(UNSUPPORTED_VIEW);
		const range = { start: { ...owner.start, row: owner.start.row + 1 }, end: { ...owner.end } };
		const { levels } = filter.sort;
		const width = owner.end.col - owner.start.col + 1;
		budget -= (width + levels.length) * (owner.end.row - owner.start.row);
		if (
			budget < 0 ||
			!levels.length ||
			levels.length > 64 ||
			levels.some(
				(key) => !Number.isInteger(key.offset) || key.offset < 0 || key.offset >= width,
			) ||
			regions.some((other) => rangesIntersect(other.range, range)) ||
			intersectsPivot(sheet, range) ||
			sheet.dataTables?.some((table) => rangesIntersect(table.ref, range)) ||
			sheet.merges.some((merge) => rangesIntersect(merge, range)) ||
			sheet.comments.some((note) => rangeContains(range, note.address)) ||
			sheet.hyperlinks.some((link) => rangesIntersect(link.range, range))
		)
			throw new Error(UNSUPPORTED_VIEW);
		regions.push({ range, sort: filter.sort });
	}
	return regions;
}

/** Avoid moving address-dependent formulas, spill followers or their cached results. */
function plainCells(sheet: Worksheet, range: CellRange) {
	forEachCellInRange(sheet, range, (cell) => {
		if (cell.formula !== undefined || cell.arrayRange || cell.cellMetadata || isSpilledCell(cell))
			throw new Error(UNSUPPORTED_VIEW);
	});
}

function sortedOrder(sheet: Worksheet, { range, sort }: Region): SheetViewOrder {
	plainCells(sheet, range);
	const options: SortOptions = { caseSensitive: !!sort.caseSensitive };
	const keys = sort.levels.map((level): SortKey => ({
		col: range.start.col + level.offset,
		descending: !!level.descending,
		...(level.customList && { customList: level.customList.split(',') }),
	}));
	const lookups = keys.map(
		(key) => key.customList && listLookup(key.customList, !!options.caseSensitive),
	);
	const sourceRows: number[] = [];
	const visible: number[] = [];
	for (let row = range.start.row; row <= range.end.row; row++) {
		sourceRows.push(row);
		const info = sheet.rowInfo.get(row);
		if (!info?.manuallyHidden && (!info?.hidden || info.filteredOut)) visible.push(row);
	}
	const units = visible.map((row) => ({
		row,
		probes: keys.map((key, i) =>
			probeCell(key, sheet.rows.get(row)?.get(key.col), row, key.col, options, lookups[i]),
		),
	}));
	units.sort((a, b) => {
		for (let i = 0; i < keys.length; i++) {
			const comparison = compareProbes(keys[i]!, a.probes[i]!, b.probes[i]!, options);
			if (comparison) return comparison;
		}
		return 0;
	});
	visible.forEach((row, i) => {
		sourceRows[row - range.start.row] = units[i]!.row;
	});
	return { range, sourceRows };
}

export function applyViewOrder(sheet: Worksheet, regions: Region[]) {
	if (!sheet.activeNamedView || !regions.length) return;
	const orders = regions.map((region) => sortedOrder(sheet, region));
	for (const order of orders) reorderViewRows(sheet, order, false);
	sheet.activeNamedView.orders = orders;
}

export function setViewSort(
	sheet: Worksheet,
	filters: SheetViewFilter[],
	range: CellRange,
	keys: SortKey[],
	hasHeader: boolean,
	options: SortOptions,
) {
	const matches = filters.filter((filter) => {
		const owner = ownerRange(sheet, filter);
		if (!owner) return false;
		const start = { ...owner.start, row: owner.start.row + (hasHeader ? 0 : 1) };
		return formatRange({ start, end: owner.end }) === formatRange(range);
	});
	const target = matches[0];
	if (
		!target ||
		matches.length !== 1 ||
		options.leftToRight ||
		keys.some(
			(key) =>
				(key.sortOn && key.sortOn !== 'value') ||
				key.customList?.some((value) => value.includes(',')),
		) ||
		new Set(keys.map((key) => key.col)).size !== keys.length
	)
		throw new Error(UNSUPPORTED_VIEW);
	if (!keys.length) {
		delete target.sort;
		return;
	}
	target.sort = {
		...(options.caseSensitive && { caseSensitive: true }),
		levels: keys.map((key) => ({
			offset: key.col - range.start.col,
			...(key.descending && { descending: true }),
			...(key.customList && { customList: key.customList.join(',') }),
		})),
	};
}

/** Inserting or moving addresses would invalidate the inverse permutation. Value
 * edits are safe and follow their records back to Default, including through undo. */
export function guardViewOrder(sheet: Worksheet, scope: EditScope, after: boolean) {
	const orders = sheet.activeNamedView?.orders;
	if (!orders) return;
	if (scope.kind === 'cells') {
		if (after)
			for (const order of orders) {
				if (scope.ranges.some((range) => rangesIntersect(range, order.range)))
					plainCells(sheet, order.range);
			}
		return;
	}
	if (
		scope.kind === 'parts' &&
		scope.parts.every((key) =>
			['view', 'state', 'namedSheetViews', 'namedViewsChanged', 'rowInfo', 'autoFilter'].includes(
				key,
			),
		)
	)
		return;
	throw new Error(UNSUPPORTED_VIEW);
}
