import { type CellAddress, type CellRange, normalizeRange, rangeContains } from '../address';
import { displayText } from '../display-text';
import { getCell } from '../cells';
import type { AutoFilter, AutoFilterColumn, FilterCriteria, Worksheet } from '../model';
import { type EditContext, sheetAt } from './context';
import type { EditScope, SheetPart } from './history';
import { compileAutoFilter, setRowFiltered, type FilterEvalOptions } from '../filter-rows';
import { createConditionalFormatEvaluator } from '../layout/cf-evaluator';
import { applyTableFilter, tableFilterBounds } from '../slicer/table-filter';
import { sortRows } from './sort';
import { reapplySavedSort, savedSortAt } from './sort-reapply';
import { reapplyNamedView, sortNamedView, updateActiveView } from './named-views';
import { moveViewFilter } from './shift-named-views';

/**
 * The current region around a cell (Ctrl+A / Ctrl+Shift+8): the smallest rectangle bounded by
 * empty rows and columns that contains the cell.
 */
export function currentRegion(sheet: Worksheet, at: CellAddress, maxProbes = Infinity): CellRange {
	const filled = (row: number, col: number): boolean => {
		if (--maxProbes < 0) throw new Error('Select the source range or a table.');
		const cell = getCell(sheet, row, col);
		return !!cell && (cell.formula !== undefined || (cell.value !== null && cell.value !== ''));
	};
	let r: CellRange = { start: { ...at }, end: { ...at } };
	for (let grew = true; grew;) {
		grew = false;
		const rowHas = (row: number): boolean => {
			for (let c = Math.max(0, r.start.col - 1); c <= r.end.col + 1; c++)
				if (filled(row, c)) return true;
			return false;
		};
		const colHas = (col: number): boolean => {
			for (let row = Math.max(0, r.start.row - 1); row <= r.end.row + 1; row++)
				if (filled(row, col)) return true;
			return false;
		};
		if (r.start.row > 0 && rowHas(r.start.row - 1)) {
			r = { start: { ...r.start, row: r.start.row - 1 }, end: r.end };
			grew = true;
		}
		if (rowHas(r.end.row + 1)) {
			r = { start: r.start, end: { ...r.end, row: r.end.row + 1 } };
			grew = true;
		}
		if (r.start.col > 0 && colHas(r.start.col - 1)) {
			r = { start: { ...r.start, col: r.start.col - 1 }, end: r.end };
			grew = true;
		}
		if (colHas(r.end.col + 1)) {
			r = { start: r.start, end: { ...r.end, col: r.end.col + 1 } };
			grew = true;
		}
	}
	return r;
}

/** Shows or hides the data rows of an auto-filter according to its column filters. */
export function applyFilter(ctx: EditContext, sheet: Worksheet, filter: AutoFilter): void {
	const { range } = filter;
	const matches = compileAutoFilter(ctx.workbook, sheet, filter, filterOptions(ctx, sheet, filter));
	for (let row = range.start.row + 1; row <= range.end.row; row++)
		setRowFiltered(sheet, row, !matches(row), !!filter.columns?.length);
}

/** Conditional-format output for colour and icon filters, built only when a column needs it. */
function filterOptions(ctx: EditContext, sheet: Worksheet, filter: AutoFilter): FilterEvalOptions {
	const needs = filter.columns?.some((c) => c.color || c.icon);
	const index = ctx.workbook.sheets.indexOf(sheet);
	if (!needs || index < 0 || !sheet.conditionalFormats.length) return {};
	try {
		const cf = createConditionalFormatEvaluator(ctx.workbook, index, (formula, at) =>
			ctx.calc.evaluate(formula, at),
		);
		return { formatAt: (row, col) => cf.at(row, col) };
	} catch {
		return {};
	}
}

/** Turns the auto-filter on for `range` (a single cell expands to its region) or off. */
export function setAutoFilter(ctx: EditContext, s: number, range: CellRange | undefined): void {
	const sheet = sheetAt(ctx.workbook, s);
	if (sheet.activeNamedView) throw new Error('Return to Default before changing the filter range.');
	let r = range && normalizeRange(range);
	if (r && r.start.row === r.end.row && r.start.col === r.end.col)
		r = currentRegion(sheet, r.start);
	const old = sheet.autoFilter;
	ctx.run(
		r ? 'Filter' : 'Clear filter',
		'view',
		[
			{
				kind: 'parts',
				sheet: s,
				parts: old
					? ['autoFilter', 'rowInfo', 'namedSheetViews', 'namedViewsChanged']
					: ['autoFilter'],
			},
		],
		() => {
			if (old) moveViewFilter(sheet, undefined, old.range, r);
			if (old) applyFilter(ctx, sheet, { range: old.range });
			if (r) sheet.autoFilter = { range: r };
			else Reflect.deleteProperty(sheet, 'autoFilter');
		},
		old
			? { sheet: s, structural: 'layout', calc: { kind: 'filter', sheet: s } }
			: { sheet: s, structural: 'layout' },
	);
}

/** Filters one auto-filter column to the given display texts (`''` keeps blanks). */
export function filterColumn(
	ctx: EditContext,
	s: number,
	col: number,
	values: string[] | undefined,
): void {
	setColumnCriteria(
		ctx,
		s,
		col,
		values && {
			values: values.filter((v) => v !== ''),
			...(values.includes('') ? { blank: true as const } : {}),
		},
	);
}

/** Sets (or with `undefined` clears) any criteria of one auto-filter or table column and reapplies. */
export function setColumnCriteria(
	ctx: EditContext,
	s: number,
	col: number,
	criteria: FilterCriteria | undefined,
	tableName?: string,
): void {
	const sheet = sheetAt(ctx.workbook, s);
	const viewParts: SheetPart[] = sheet.activeNamedView
		? ['namedSheetViews', 'namedViewsChanged']
		: [];
	if (tableName !== undefined) {
		const table = sheet.tables.find((t) => t.name === tableName);
		if (!table || !table.headerRow || col < table.range.start.col || col > table.range.end.col)
			throw new Error('The column is not inside the specified table.');
		const offset = col - table.range.start.col;
		const tableCol = table.columns[offset];
		if (!tableCol) throw new Error('The column is not inside the specified table.');
		ctx.run(
			criteria ? 'Filter column' : 'Clear column filter',
			'view',
			[{ kind: 'parts', sheet: s, parts: ['tables', 'rowInfo', ...viewParts] }],
			() => {
				if (!criteria) {
					delete tableCol.filter;
				} else if (criteria.values !== undefined || criteria.blank) {
					tableCol.filter = {
						values: [...(criteria.values ?? [])],
						...(criteria.blank ? { blank: true as const } : {}),
					};
				} else {
					const bounds = tableFilterBounds(table);
					const probe: AutoFilter = { range: bounds, columns: [{ offset, ...criteria }] };
					const match = compileAutoFilter(
						ctx.workbook,
						sheet,
						probe,
						filterOptions(ctx, sheet, probe),
					);
					const kept = new Set<string>();
					let blank = false;
					for (let row = bounds.start.row + 1; row <= bounds.end.row; row++) {
						if (!match(row)) continue;
						const text = displayText(ctx.workbook, getCell(sheet, row, col));
						if (text === '') blank = true;
						else kept.add(text);
					}
					tableCol.filter = { values: [...kept], ...(blank ? { blank: true as const } : {}) };
				}
				if (!updateActiveView(ctx.workbook, sheet)) applyTableFilter(ctx.workbook, sheet, table);
			},
			{ sheet: s, structural: 'layout', calc: { kind: 'filter', sheet: s } },
		);
		return;
	}
	const filter = sheet.autoFilter;
	if (!filter || col < filter.range.start.col || col > filter.range.end.col)
		throw new Error('The column is not inside an auto-filter range.');
	const offset = col - filter.range.start.col;
	ctx.run(
		criteria ? 'Filter column' : 'Clear column filter',
		'view',
		[{ kind: 'parts', sheet: s, parts: ['autoFilter', 'rowInfo', ...viewParts] }],
		() => {
			const old = filter.columns?.find((fc) => fc.offset === offset);
			const columns = (filter.columns ?? []).filter((fc) => fc.offset !== offset);
			if (criteria) {
				const entry: AutoFilterColumn = { offset, ...structuredClone(criteria) };
				if (old?.hiddenButton) entry.hiddenButton = true;
				columns.push(entry);
			}
			columns.sort((a, b) => a.offset - b.offset);
			const next: AutoFilter = { ...filter };
			if (columns.length) next.columns = columns;
			else delete next.columns;
			sheet.autoFilter = next;
			if (!updateActiveView(ctx.workbook, sheet)) applyFilter(ctx, sheet, next);
		},
		{ sheet: s, structural: 'layout', calc: { kind: 'filter', sheet: s } },
	);
}

/**
 * Data > Reapply: re-runs the saved sort (of the table or filter around `at`, else the sheet's)
 * and re-evaluates every column criterion against the current cell values.
 */
export function reapplyFilter(ctx: EditContext, s: number, at?: CellAddress): void {
	const sheet = sheetAt(ctx.workbook, s);
	const filter = sheet.autoFilter;
	if (sheet.activeNamedView) return reapplyNamedView(ctx, s);
	const saved = savedSortAt(sheet, at);
	if (!filter && !saved) return;
	ctx.run(
		'Reapply',
		saved ? 'cells' : 'view',
		saved ? [{ kind: 'sheet', sheet: s }] : [{ kind: 'parts', sheet: s, parts: ['rowInfo'] }],
		() => {
			if (saved) reapplySavedSort(ctx, s, saved);
			if (filter) applyFilter(ctx, sheet, filter);
		},
		saved
			? { sheet: s, structural: true }
			: { sheet: s, structural: 'layout', calc: { kind: 'filter', sheet: s } },
	);
}

/** Sorts the table or auto-filter range containing `col` by that column, keeping its header. */
export function sortByColumn(ctx: EditContext, s: number, col: number, descending: boolean): void {
	const sheet = sheetAt(ctx.workbook, s);
	const table = sheet.tables.find((t) => col >= t.range.start.col && col <= t.range.end.col);
	const filter = sheet.autoFilter;
	const target = table
		? { range: table.range, header: table.headerRow, totals: table.totalsRow }
		: filter && rangeContains(filter.range, { row: filter.range.start.row, col })
			? { range: filter.range, header: true, totals: false }
			: undefined;
	if (!target) throw new Error('The column is not inside a table or an auto-filter range.');
	const range = target.totals
		? { start: target.range.start, end: { ...target.range.end, row: target.range.end.row - 1 } }
		: target.range;
	if (sheet.activeNamedView)
		return sortNamedView(ctx, s, range, [{ col, descending }], target.header);
	const parts: SheetPart[] = [];
	if (sheet.comments.length) parts.push('comments');
	if (sheet.hyperlinks.length) parts.push('hyperlinks');
	const scopes: EditScope[] = [{ kind: 'cells', sheet: s, ranges: [range] }];
	if (parts.length) scopes.push({ kind: 'parts', sheet: s, parts });
	ctx.run(
		descending ? 'Sort Z to A' : 'Sort A to Z',
		'cells',
		scopes,
		() => sortRows(sheet, range, [{ col, descending }], target.header),
		{ sheet: s, ranges: [range] },
	);
}
