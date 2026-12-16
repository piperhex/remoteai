import { forEachChart } from '../drawing-charts';
import type { Workbook, Worksheet } from '../model';
import { boundingStart, formatRange, quoteSheetName, type CellAddress } from '../address';
import { sparklineDataRange } from './sparkline-ranges';
import { getCell } from '../cells';
import type { CellPosition } from './deps';
import { rewritePreservedFormulas } from './shift-preserved';
import { rewriteConditionalRule } from './conditional-formulas';
import { xlsxChartKit } from '../chart-engine';

/**
 * Rewrites one formula; `formulaSheet` is the sheet unqualified references point at.
 * `at` identifies the origin of a cell-based formula, including its enclosing table.
 */
export type FormulaRewrite = (formula: string, formulaSheet: string, at?: CellAddress) => string;

/** Applies `rewrite`, keeping the original when the formula cannot be parsed. */
function safe(
	rewrite: FormulaRewrite,
	formula: string,
	formulaSheet: string,
	at?: CellAddress,
): string {
	try {
		return rewrite(formula, formulaSheet, at);
	} catch {
		return formula;
	}
}

/**
 * Visits every formula the workbook keeps: cell formulas, conditional-format and validation
 * formulas, defined names, chart series references and in-workbook hyperlink locations.
 * `formulaCells` can reuse a history capture, provided it also includes newly written formulas.
 */
export function rewriteFormulas(
	workbook: Workbook,
	rewrite: FormulaRewrite,
	formulaCells?: readonly CellPosition[],
): void {
	const bySheet = formulaCells && new Map<number, CellAddress[]>();
	if (bySheet)
		for (const cell of formulaCells ?? []) {
			const positions = bySheet.get(cell.sheet);
			if (positions) positions.push(cell);
			else bySheet.set(cell.sheet, [cell]);
		}
	workbook.sheets.forEach((sheet, index) => {
		rewriteSheetFormulas(sheet, rewrite, bySheet ? (bySheet.get(index) ?? []) : undefined);
		for (const report of sheet.odsReports ?? []) {
			if (report.editable) continue;
			const source = workbook.sheets.find((s) => s.sheetId === report.sourceId);
			if (!source) continue;
			const ref = `${quoteSheetName(source.name)}!${formatRange(report.source)}`;
			const next = safe(rewrite, ref, sheet.name);
			if (ref === next) continue;
			// A rename resolves by sheet id at save time. A structural edit can move the range.
			if (next.startsWith('#REF!') || next.endsWith('!#REF!')) {
				// A removed range has no live source. Do not attach its report to cells
				// shifted into its old address. Save will report the omitted definition.
				report.sourceId = -1;
				continue;
			}
			try {
				const moved = sparklineDataRange(workbook, index, next);
				report.sourceId = workbook.sheets[moved.sheet]!.sheetId;
				report.source = moved.range;
			} catch {
				// A sheet being renamed still has its old name during the reference rewrite.
			}
		}
	});
	for (const definedName of workbook.definedNames) {
		const local =
			definedName.localSheet === undefined ? undefined : workbook.sheets[definedName.localSheet];
		definedName.formula = safe(rewrite, definedName.formula, local?.name ?? '');
	}
}

/**
 * The per-sheet part of {@link rewriteFormulas}: cell, conditional-format, validation, table
 * column (calculated and totals) formulas, hyperlink locations, chart series references and the
 * `xm:f` formulas of preserved extensions (sparkline sources, x14 formats and validations).
 */
export function rewriteSheetFormulas(
	sheet: Worksheet,
	rewrite: FormulaRewrite,
	formulaCells?: readonly CellAddress[],
	includeCharts = true,
): void {
	rewritePreservedFormulas(sheet, rewrite);
	for (const control of sheet.drawings) {
		if (control.kind !== 'formControl' || control.activeX) continue;
		for (const key of ['linkedCell', 'listRange'] as const) {
			const reference = control[key];
			if (!reference) continue;
			const next = safe(rewrite, reference, sheet.name);
			if (next === reference) continue;
			control[key] = next;
			control.edited = true;
		}
	}
	for (const pivot of sheet.pivotTables ?? []) {
		const next = safe(rewrite, pivot.source, sheet.name);
		if (next !== pivot.source) {
			pivot.source = next;
			pivot.dirty = true;
		}
	}
	{
		const name = sheet.name;
		for (const table of sheet.tables)
			for (const [index, column] of table.columns.entries()) {
				if (column.totalsRowFormula !== undefined)
					column.totalsRowFormula = safe(rewrite, column.totalsRowFormula, name, {
						row: table.range.end.row,
						col: table.range.start.col + index,
					});
				if (column.calculatedColumnFormula !== undefined)
					column.calculatedColumnFormula = safe(rewrite, column.calculatedColumnFormula, name, {
						row: table.range.start.row + (table.headerRow ? 1 : 0),
						col: table.range.start.col + index,
					});
			}
		if (formulaCells) {
			for (const at of formulaCells) {
				const cell = getCell(sheet, at.row, at.col);
				if (cell?.formula !== undefined) cell.formula = safe(rewrite, cell.formula, name, at);
			}
		} else {
			// Map callbacks avoid an entry-array allocation for every cell on large sheets.
			sheet.rows.forEach((cells, row) =>
				cells.forEach((cell, col) => {
					if (cell.formula !== undefined)
						cell.formula = safe(rewrite, cell.formula, name, { row, col });
				}),
			);
		}
		for (const cf of sheet.conditionalFormats)
			for (const rule of cf.rules)
				rewriteConditionalRule(rule, (f) => rewrite(f, name, boundingStart(cf.ranges)));
		for (const dv of sheet.dataValidations) {
			if (dv.formula1 !== undefined)
				dv.formula1 = safe(rewrite, dv.formula1, name, boundingStart(dv.ranges));
			if (dv.formula2 !== undefined)
				dv.formula2 = safe(rewrite, dv.formula2, name, boundingStart(dv.ranges));
		}
		for (const link of sheet.hyperlinks)
			if (link.location && /![A-Za-z$]/.test(link.location))
				link.location = safe(rewrite, link.location, name);
		if (!includeCharts) return;
		forEachChart(sheet.drawings, (drawing) => {
			for (const series of drawing.series) {
				if (series.nameRef) series.nameRef = safe(rewrite, series.nameRef, name);
				if (series.categoriesRef) series.categoriesRef = safe(rewrite, series.categoriesRef, name);
				if (series.valuesRef) series.valuesRef = safe(rewrite, series.valuesRef, name);
			}
			if (drawing.chartSpace)
				xlsxChartKit().rewriteChartSpaceReferences(drawing.chartSpace, (formula) =>
					safe(rewrite, formula, name),
				);
		});
	}
}
