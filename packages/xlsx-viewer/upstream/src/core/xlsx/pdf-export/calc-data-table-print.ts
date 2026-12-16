import { parseAddress, rangeContains } from '../address';
import { getCell } from '../cells';
import { createCalcEngine } from '..';
import { printRange } from '../layout/print-layout';
import type { Workbook, Worksheet } from '../model';

/**
 * Calc checks the right edge of the inferred print range for overflow before drawing the cells.
 * An imported horizontal data table can evaluate its last result during that scan. A formula
 * reached through the table header still has its imported cache at this point. The original
 * workbook retains its Excel result and formula for subsequent calculation and saving.
 */
export function calcDataTablePrintValues(workbook: Workbook): Workbook {
	if (workbook.fullCalcOnLoad || !workbook.sheets.some(({ dataTables }) => dataTables?.length))
		return workbook;
	const calc = createCalcEngine(workbook);
	let changed = false;
	const sheets = workbook.sheets.map((sheet, index): Worksheet => {
		if (
			!sheet.dataTables?.length ||
			sheet.pageSetup?.printArea ||
			workbook.definedNames.some(
				({ name, localSheet }) => name === '_xlnm.Print_Area' && localSheet === index,
			)
		)
			return sheet;
		const last = printRange(workbook, index)?.end.col;
		let rows: Worksheet['rows'] | undefined;
		for (const table of sheet.dataTables) {
			const { start, end } = table.ref;
			if (!table.dtr || table.dt2D || table.del1 || start.col === 0 || end.col !== last) continue;
			const input = parseAddress(table.r1);
			if (!input) continue;
			for (const row of sheet.rows.keys()) {
				if (row < start.row || row > end.row) continue;
				const header = getCell(sheet, row, start.col - 1);
				const address = header?.formula && parseAddress(header.formula.trim());
				if (!address) continue;
				const dependency = getCell(sheet, address.row, address.col);
				if (!dependency?.formula || typeof dependency.value !== 'number') continue;
				const readsInput = calc
					.precedents({ sheet: index, ...address })
					.some(({ sheet, range }) => sheet === index && rangeContains(range, input));
				if (!readsInput) continue;
				const current = getCell(sheet, row, end.col);
				if (current?.value === dependency.value) continue;
				rows ??= new Map(sheet.rows);
				const cells = new Map(rows.get(row));
				cells.set(end.col, { ...current, value: dependency.value });
				rows.set(row, cells);
			}
		}
		if (!rows) return sheet;
		changed = true;
		return { ...sheet, rows };
	});
	return changed ? { ...workbook, sheets } : workbook;
}
