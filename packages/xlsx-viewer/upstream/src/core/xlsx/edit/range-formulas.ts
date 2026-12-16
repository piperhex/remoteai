import { MAX_COL, MAX_ROW, type CellAddress } from '../address';
import { parseFormula } from '../formula/parser';
import { formulaFromR1C1 } from '../formula/reference-style';
import { translateFormula } from '../formula/transform';
import type { CellValue } from '../model';
import { clearContents, syncTableHeader, writeScopes, writeValue } from './cell-values';
import { ensureCell, sheetAt, type EditContext } from './context';
import { cellRange } from './range-math';

export interface RangeFormulaOptions {
	/** Translate one A1 formula relative to the first cell of the target. */
	fill?: boolean;
	/** R1C1 references are relative to each destination cell. */
	r1c1?: boolean;
	/** Use Formula2 array evaluation instead of implicit intersection. */
	dynamic?: boolean;
}

/** One history entry for a formula block. Non-formula strings stay literal,
 * including numeric text. Invalid entries roll the entire assignment back. */
export function setRangeFormulas(
	ctx: EditContext,
	index: number,
	at: CellAddress,
	values: CellValue[][],
	options: RangeFormulaOptions,
): void {
	const sheet = sheetAt(ctx.workbook, index);
	const width = values[0]?.length ?? 0;
	if (
		!width ||
		values.some((row) => row.length !== width) ||
		!Number.isInteger(at.col) ||
		!Number.isInteger(at.row) ||
		at.col < 0 ||
		at.row < 0 ||
		at.row + values.length - 1 > MAX_ROW ||
		at.col + width - 1 > MAX_COL
	)
		throw new RangeError('Invalid formula range.');
	const range = cellRange(at.row, at.col, at.row + values.length - 1, at.col + width - 1);
	ctx.run(
		'Edit formulas',
		'cells',
		writeScopes(sheet, index, range),
		() => {
			values.forEach((line, r) =>
				line.forEach((value, c) => {
					const row = at.row + r;
					const col = at.col + c;
					if (typeof value === 'string' && value.startsWith('=')) {
						const expression = value.slice(1);
						if (!expression.trim() || expression.length > 8192)
							throw new RangeError('Invalid Excel formula.');
						const formula = options.r1c1
							? formulaFromR1C1(expression, { row, col })
							: options.fill && (r || c)
								? translateFormula(expression, r, c)
								: expression;
						if (formula.length > 8192) throw new RangeError('Invalid Excel formula.');
						parseFormula(formula);
						const cell = ensureCell(sheet, row, col);
						clearContents(cell);
						cell.formula = formula;
						if (!options.dynamic) cell.legacyFormula = true;
					} else writeValue(sheet, row, col, value);
					syncTableHeader(ctx, sheet, row, col);
				}),
			);
		},
		{ sheet: index, ranges: [range] },
	);
}
