import { rangeContains, type CellRange } from '../address';
import {
	deleteTableReferences,
	renameTableColumnsInFormula,
	type TableDeletion,
} from '../formula/table-refs';
import type { Table, Workbook, Worksheet } from '../model';
import type { AxisShift } from './range-math';
import { rewriteFormulas } from './shift-formulas';
import type { Band } from './shift-sheet';

/** Resolve structured references while the old headers and cell positions still exist. */
export function shiftTableReferences(
	book: Workbook,
	sheet: Worksheet,
	shift: AxisShift,
	band?: Band,
	tables = sheet.tables,
): void {
	if (shift.count >= 0) return;
	const deletions = new Map<string, TableDeletion>();
	const affected: Table[] = [];
	const other = shift.axis === 'row' ? 'col' : 'row';
	for (const table of tables) {
		const { start, end } = table.range;
		if (band && (band.lo > start[other] || band.hi < end[other])) continue;
		const first = shift.at - start[shift.axis];
		const last = first - shift.count - 1;
		const extent = end[shift.axis] - start[shift.axis];
		const whole = first <= 0 && last >= extent;
		if (!whole && (shift.axis === 'row' || last < 0 || first > extent)) continue;
		const columns = table.columns.map((column) => column.name);
		const positions = new Map(columns.map((name, index) => [name.toLowerCase(), index]));
		const deletion = { columns, positions, first, last, whole };
		affected.push(table);
		deletions.set(table.name.toLowerCase(), deletion);
		deletions.set(table.displayName.toLowerCase(), deletion);
	}
	if (!affected.length) return;
	rewriteFormulas(book, (formula, owner, at) => {
		const table =
			owner === sheet.name && at && formula.includes('[')
				? affected.find((entry) => rangeContains(entry.range, at))
				: undefined;
		return deleteTableReferences(
			formula,
			deletions,
			table && deletions.get(table.name.toLowerCase()),
		);
	});
}

/** Apply simultaneous changes against the original names, including column swaps. */
export function renameColumnReferences(
	book: Workbook,
	sheet: Worksheet,
	table: Table,
	names: readonly string[],
): void {
	const changed = new Map<string, string>();
	for (const [i, column] of table.columns.entries()) {
		const name = names[i];
		if (name && name !== column.name) changed.set(column.name.toLowerCase(), name);
	}
	if (changed.size)
		rewriteFormulas(book, (formula, owner, at) =>
			renameTableColumnsInFormula(
				formula,
				table,
				changed,
				owner === sheet.name && !!at && rangeContains(table.range, at),
			),
		);
}

/** Only the table loses columns on resize. Other tables in the same columns stay put. */
export function trimTableReferences(
	book: Workbook,
	sheet: Worksheet,
	table: Table,
	next: CellRange,
): void {
	const { start, end } = table.range;
	for (const [at, count] of [
		[start.col, start.col - next.start.col],
		[next.end.col + 1, next.end.col - end.col],
	] as const) {
		if (count < 0)
			shiftTableReferences(book, sheet, { axis: 'col', at, count }, undefined, [table]);
	}
}
