import { createOfficeGuid } from '../crypto/uuid';
import { formatRange } from './address';
import { hasFilterCriteria } from './filter-menu';
import { compileAutoFilter, setRowFiltered } from './filter-rows';
import type { AutoFilter, SheetViewFilter, SheetViewOrder, Workbook, Worksheet } from './model';
import { tableAutoFilter, tableFilterBounds } from './slicer/table-filter';

export const UNSUPPORTED_VIEW = 'This sheet view has filters or sorts that cannot be applied here.';

/** A view owns criteria. Sheet data, table definitions and manually hidden rows are shared. */
export function captureSheetFilters(
	sheet: Worksheet,
	previous: SheetViewFilter[] = [],
): SheetViewFilter[] {
	const result: SheetViewFilter[] = [];
	const capture = (filter: AutoFilter, tableId?: number) => {
		const old = previous.find((entry) => entry.tableId === tableId);
		const columns = structuredClone(filter.columns ?? []);
		if (columns.some((c) => c.color || c.icon || (!hasFilterCriteria(c) && !c.hiddenButton)))
			throw new Error(UNSUPPORTED_VIEW);
		result.push({
			id: filter.uid ?? old?.id ?? createOfficeGuid(),
			columns,
			...(old?.sort && { sort: structuredClone(old.sort) }),
			...(tableId !== undefined ? { tableId } : { range: structuredClone(filter.range) }),
		});
	};
	if (sheet.autoFilter) capture(sheet.autoFilter);
	for (const table of sheet.tables) {
		if (!table.headerRow) continue;
		if (table.filterNotModeled || table.columns.some((column) => column.hasOpaqueFilterCriteria))
			throw new Error(UNSUPPORTED_VIEW);
		const filter: AutoFilter = tableAutoFilter(table) ?? { range: tableFilterBounds(table) };
		if (table.filterUid) filter.uid = table.filterUid;
		capture(filter, table.id);
	}
	return result;
}

/** Resolve each filter against its own region and combine overlapping row masks. */
export function applySheetFilters(
	book: Workbook,
	sheet: Worksheet,
	filters: SheetViewFilter[],
): void {
	const entries = new Map(filters.map((entry) => [entry.tableId, entry]));
	if (entries.size !== filters.length) throw new Error(UNSUPPORTED_VIEW);
	const regions: AutoFilter[] = [];
	const current = sheet.autoFilter;
	if (current) {
		const entry = entries.get(undefined);
		if (entry && (!entry.range || formatRange(entry.range) !== formatRange(current.range)))
			throw new Error(UNSUPPORTED_VIEW);
		const next = { ...current };
		if (entry?.columns.length) next.columns = structuredClone(entry.columns);
		else delete next.columns;
		sheet.autoFilter = next;
		regions.push(next);
		entries.delete(undefined);
	}
	for (const table of sheet.tables) {
		if (!table.headerRow) continue;
		const entry = entries.get(table.id);
		entries.delete(table.id);
		for (const column of table.columns) delete column.filter;
		for (const column of entry?.columns ?? []) {
			const target = table.columns[column.offset];
			if (!target || !column.values) throw new Error(UNSUPPORTED_VIEW);
			target.filter = { values: [...column.values], ...(column.blank ? { blank: true } : {}) };
		}
		regions.push(tableAutoFilter(table) ?? { range: tableFilterBounds(table) });
	}
	if (entries.size) throw new Error(UNSUPPORTED_VIEW);
	applyViewRows(book, sheet, regions);
}

/** A column edit in one region must not reveal rows hidden by another. */
export function refreshViewRows(book: Workbook, sheet: Worksheet): void {
	const regions = sheet.autoFilter ? [sheet.autoFilter] : [];
	for (const table of sheet.tables) {
		if (table.headerRow)
			regions.push(tableAutoFilter(table) ?? { range: tableFilterBounds(table) });
	}
	applyViewRows(book, sheet, regions);
}

function applyViewRows(book: Workbook, sheet: Worksheet, regions: AutoFilter[]): void {
	const visible = new Map<number, boolean>();
	let budget = 2_000_000;
	for (const filter of regions) {
		const { start, end } = filter.range;
		budget -= (end.row - start.row) * Math.max(1, filter.columns?.length ?? 0);
		if (budget < 0 || filter.columns?.some((c) => c.offset < 0 || c.offset > end.col - start.col))
			throw new Error(UNSUPPORTED_VIEW);
		const matches = compileAutoFilter(book, sheet, filter);
		for (let row = start.row + 1; row <= end.row; row++)
			visible.set(row, visible.get(row) !== false && matches(row));
	}
	const filtered = regions.some((filter) => filter.columns?.some(hasFilterCriteria));
	for (const [row, shown] of visible) setRowFiltered(sheet, row, !shown, filtered);
}

/** Apply a permutation from an immutable snapshot of the affected rows. On export
 * only the affected row maps are detached. Cells on either side stay in place. */
export function reorderViewRows(sheet: Worksheet, order: SheetViewOrder, inverse: boolean): void {
	const {
		range: { start, end },
		sourceRows,
	} = order;
	const count = end.row - start.row + 1;
	if (
		sourceRows.length !== count ||
		new Set(sourceRows).size !== count ||
		sourceRows.some((row) => !Number.isInteger(row) || row < start.row || row > end.row)
	)
		throw new Error(UNSUPPORTED_VIEW);
	const rows = sourceRows.map((_, i) => sheet.rows.get(start.row + i));
	for (const [i, row] of sourceRows.entries()) {
		const here = start.row + i;
		if (row === here) continue;
		const from = inverse ? here : row;
		const to = inverse ? row : here;
		const copy = new Map(rows[to - start.row]);
		for (const col of copy.keys()) if (col >= start.col && col <= end.col) copy.delete(col);
		for (const [col, cell] of rows[from - start.row] ?? [])
			if (col >= start.col && col <= end.col) copy.set(col, cell);
		if (copy.size) sheet.rows.set(to, copy);
		else sheet.rows.delete(to);
	}
}

export function restoreDefaultOrder(sheet: Worksheet): void {
	const active = sheet.activeNamedView;
	if (!active?.orders) return;
	for (const order of active.orders) reorderViewRows(sheet, order, true);
	delete active.orders;
}

/** A save can overlap an edit. Never switch the live grid back to Default while serializing. */
export function defaultViewWorkbook(book: Workbook): Workbook {
	if (!book.sheets.some((sheet) => sheet.activeNamedView)) return book;
	const result = { ...book, sheets: book.sheets.slice() };
	book.sheets.forEach((sheet, index) => {
		if (!sheet.activeNamedView) return;
		// Formulas such as SUBTOTAL can have a different cached result in Default.
		result.valuesStale = true;
		const copy = {
			...sheet,
			rowInfo: new Map(sheet.rowInfo),
			tables: structuredClone(sheet.tables),
			rows: sheet.activeNamedView.orders ? new Map(sheet.rows) : sheet.rows,
			activeNamedView: { ...sheet.activeNamedView },
		};
		result.sheets[index] = copy;
		restoreDefaultOrder(copy);
		applySheetFilters(result, copy, sheet.activeNamedView.defaults);
		Reflect.deleteProperty(copy, 'activeNamedView');
	});
	return result;
}
