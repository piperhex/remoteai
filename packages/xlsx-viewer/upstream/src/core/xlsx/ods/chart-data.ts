import { MAX_CACHE_BLANK_POINTS, type ChartPointBudget } from '../../chart/point-limit';
import { rangeSize } from '../address';
import { getValue } from '../cells';
import type { CellValue, Workbook } from '../model';
import { NS, attr, intAttr, is, kids } from './odf';
import { rangeAddress, readTableRange } from './ranges';
import { readCell } from './read-cell';

/** An embedded chart can have its own data table. Read only stored values and never
 * install cells or formulas from that table in the host workbook. */
function localRows(table: Element, budget: ChartPointBudget, date1904: boolean) {
	const rows: CellValue[][] = [];
	const records = kids(table).flatMap((node) =>
		is(node, NS.table, 'table-header-rows') || is(node, NS.table, 'table-rows')
			? kids(node)
			: [node],
	);
	for (const row of records) {
		if (!is(row, NS.table, 'table-row')) continue;
		const count = intAttr(row, NS.table, 'number-rows-repeated', 1);
		if (count > budget.blanks || !count) return undefined;
		budget.blanks -= count;
		const values: CellValue[] = [];
		for (const cell of kids(row)) {
			if (!is(cell, NS.table, 'table-cell') && !is(cell, NS.table, 'covered-table-cell')) continue;
			const repeat = intAttr(cell, NS.table, 'number-columns-repeated', 1);
			if (repeat > budget.blanks || !repeat) return undefined;
			budget.blanks -= repeat;
			const value = readCell(cell, rows.length, values.length, date1904).cell.value;
			for (let i = 0; i < repeat; i++) values.push(value);
		}
		for (let i = 0; i < count; i++) rows.push(values);
	}
	return rows;
}

export function chartData(
	book: Workbook,
	table: Element | undefined,
	budget: ChartPointBudget,
	parent: boolean,
) {
	const localName = attr(table, NS.table, 'name');
	let local: CellValue[][] | undefined;
	let loaded = false;
	return (address: string | undefined, single = false) => {
		const source = address && readTableRange(address);
		if (!source || !address) return undefined;
		const { start, end } = source.range;
		const count = rangeSize(source.range);
		if (start.row !== end.row && start.col !== end.col) return undefined;
		if (count < 1 || count > budget.blanks || count > (single ? 1 : MAX_CACHE_BLANK_POINTS))
			return undefined;
		const internal = !parent && table && localName === source.sheet;
		const sheet = internal ? undefined : book.sheets.find((sheet) => sheet.name === source.sheet);
		if (!sheet && !internal) return undefined;
		budget.blanks -= count;
		if (internal && table && !loaded) {
			loaded = true;
			local = localRows(table, budget, book.date1904);
		}
		if (internal && !local) return undefined;
		const values: CellValue[] = [];
		for (let row = start.row; row <= end.row; row++)
			for (let col = start.col; col <= end.col; col++)
				values.push(sheet ? getValue(sheet, row, col) : (local?.[row]?.[col] ?? null));
		return { values, ref: sheet ? rangeAddress(address) : undefined };
	};
}
