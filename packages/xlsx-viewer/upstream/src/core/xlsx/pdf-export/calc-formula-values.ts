import { cellKey, type CellRange } from '../address';
import { forEachCell } from '../cells';
import { FormulaError } from '../formula/ast';
import { createCalcEngine } from '..';
import type { CellPosition } from '../formula/engine';
import { isSpilledCell } from '../formula/spill';
import { joinTokens, tokenize } from '../formula/tokenizer';
import { MergeSweep } from '../layout/merge-sweep';
import {
	cellError,
	isCellError,
	type Cell,
	type CellError,
	type Workbook,
	type Worksheet,
} from '../model';
import { calcDirectFormulaCell, calcFormulaCaptions } from './calc-formula-caption';

const UNKNOWN_OPERATOR = cellError('#NAME?');
// The formula engine propagates this value through dependencies. Identity separates the
// Calc error caption from ordinary #VALUE! cells in the print workbook.
export const CALC_MISSING_OPERATOR = cellError('#VALUE!');

const REFERENCE_FUNCTIONS = new Set([
	'COUNT',
	'TYPE',
	'ISREF',
	'ISFORMULA',
	'ISNUMBER',
	'ISTEXT',
	'ISERROR',
	'ISBLANK',
]);

function usesIntersection(tokens: ReturnType<typeof tokenize>): boolean {
	return tokens.some(
		(token) =>
			(token.kind === 'op' && token.text === '@') ||
			(token.kind === 'func' && /^SINGLE$/iu.test(token.text)),
	);
}

/** Calc keeps the cached calculation for a scalar intersection and labels an imported error. */
export function calcCachedIntersectionError(cell: Cell | undefined): boolean {
	if (
		!cell?.formula ||
		cell.dynamicArray ||
		cell.arrayRange ||
		!isCellError(cell.value) ||
		!/@|SINGLE/iu.test(cell.formula)
	)
		return false;
	try {
		return usesIntersection(tokenize(cell.formula));
	} catch (error) {
		if (!(error instanceof FormulaError)) throw error;
		return false;
	}
}

function importedOperatorError(cell: Cell): CellError | undefined {
	const formula = cell.formula;
	if (!formula || !/[@#]|ANCHORARRAY|SINGLE/iu.test(formula)) return;
	try {
		const tokens = tokenize(formula);
		const spill = tokens.some(
			(token) => token.spill || (token.kind === 'func' && /^ANCHORARRAY$/iu.test(token.text)),
		);
		if (spill) {
			const first = tokens.find((token) => token.kind !== 'ws');
			return first?.kind === 'func' && REFERENCE_FUNCTIONS.has(first.text.toUpperCase())
				? CALC_MISSING_OPERATOR
				: UNKNOWN_OPERATOR;
		}
		if ((cell.arrayRange || cell.dynamicArray) && usesIntersection(tokens)) return UNKNOWN_OPERATOR;
	} catch (error) {
		if (!(error instanceof FormulaError)) throw error;
	}
	return undefined;
}

function matrixConcatenation(cell: Cell): string | undefined {
	if (
		(!cell.arrayRange && !cell.dynamicArray) ||
		!cell.formula ||
		!cell.formula.includes('&') ||
		!cell.formula.includes('{')
	)
		return;
	try {
		const tokens = tokenize(cell.formula);
		if (!tokens.some((token) => token.kind === 'op' && token.text === '&')) return;
		let inside = false;
		let changed = false;
		for (const token of tokens) {
			if (token.kind === 'lbrace') inside = true;
			if (token.kind === 'rbrace') inside = false;
			if (inside && token.kind === 'bool') {
				token.text = token.value ? '1' : '0';
				changed = true;
			}
		}
		return changed ? joinTokens(tokens) : undefined;
	} catch (error) {
		if (!(error instanceof FormulaError)) throw error;
		return undefined;
	}
}

function sheetImports(workbook: Workbook, sheet: Worksheet) {
	const values = new Map<number, CellError>();
	const matrixChecks = new Set<number>();
	const formulas = new Map<number, string>();
	const missing: CellRange[] = [];
	const unknown: CellRange[] = [];
	forEachCell(sheet, (cell, row, col) => {
		const key = cellKey(row, col);
		const error = importedOperatorError(cell);
		if (error) {
			values.set(key, error);
			if (cell.arrayRange)
				(error === CALC_MISSING_OPERATOR ? missing : unknown).push(cell.arrayRange);
			return;
		}
		if (cell.formula && /^ISFORMULA\s*\(/iu.test(cell.formula)) {
			try {
				if (isSpilledCell(calcDirectFormulaCell(workbook, sheet, cell.formula)))
					matrixChecks.add(key);
			} catch (error) {
				if (!(error instanceof FormulaError)) throw error;
			}
		}
		const formula = matrixConcatenation(cell);
		if (formula !== undefined) formulas.set(key, formula);
	});
	return { values, missing, unknown, matrixChecks, formulas };
}

function projectSheet(
	captionAt: ReturnType<typeof calcFormulaCaptions>,
	sheet: Worksheet,
	index: number,
	errors: ReturnType<typeof sheetImports>,
	changed: CellPosition[],
): Worksheet {
	const spills = new Map<number, CellRange>();
	forEachCell(sheet, (cell, row, col) => {
		if (!isSpilledCell(cell)) return;
		const { spillAnchor } = cell;
		const key = cellKey(spillAnchor.row, spillAnchor.col);
		const range = spills.get(key) ?? { start: { ...spillAnchor }, end: { ...spillAnchor } };
		range.end.row = Math.max(range.end.row, row);
		range.end.col = Math.max(range.end.col, col);
		spills.set(key, range);
	});
	const missing = new MergeSweep(errors.missing);
	const unknown = new MergeSweep(errors.unknown);
	const rows: Worksheet['rows'] = new Map();
	for (const [row, cells] of [...sheet.rows].sort(([a], [b]) => a - b)) {
		missing.moveTo(row);
		unknown.moveTo(row);
		const next = new Map<number, Cell>();
		for (const [col, cell] of cells) {
			const key = cellKey(row, col);
			const copy = { ...cell };
			const anchor = isSpilledCell(copy) ? copy.spillAnchor : undefined;
			const caption = sheet.view.showFormulas ? undefined : captionAt(sheet, row, col);
			const error =
				errors.values.get(key) ??
				(anchor ? errors.values.get(cellKey(anchor.row, anchor.col)) : undefined) ??
				(missing.at(col).merged
					? CALC_MISSING_OPERATOR
					: unknown.at(col).merged
						? UNKNOWN_OPERATOR
						: undefined);
			if (isSpilledCell(copy)) Reflect.deleteProperty(copy, 'spillAnchor');
			const imported = error ?? caption ?? (errors.matrixChecks.has(key) ? true : undefined);
			if (imported !== undefined) {
				copy.value = imported;
				delete copy.formula;
				delete copy.arrayRange;
				changed.push({ sheet: index, row, col });
			} else if (copy.formula !== undefined) {
				const formula = errors.formulas.get(key);
				if (formula !== undefined) {
					copy.formula = formula;
					changed.push({ sheet: index, row, col });
				}
				if (copy.dynamicArray)
					copy.arrayRange ??= spills.get(key) ?? { start: { row, col }, end: { row, col } };
				else if (!copy.arrayRange) copy.legacyFormula = true;
			}
			delete copy.dynamicArray;
			next.set(col, copy);
		}
		rows.set(row, next);
	}
	return { ...sheet, rows };
}

/** Recalculate dependents of operators Calc cannot import, using a private print workbook. */
export function calcOperatorValues(
	workbook: Workbook,
	date: Date,
	captionAt = calcFormulaCaptions(workbook),
): Workbook {
	const errors = workbook.sheets.map((sheet) => sheetImports(workbook, sheet));
	if (
		errors.every(
			({ values, matrixChecks, formulas }) => !values.size && !matrixChecks.size && !formulas.size,
		)
	)
		return workbook;
	const changed: CellPosition[] = [];
	const print = {
		...workbook,
		sheets: workbook.sheets.map((sheet, i) =>
			projectSheet(captionAt, sheet, i, errors[i]!, changed),
		),
		warnings: [...workbook.warnings],
		fullCalcOnLoad: false,
	};
	const engine = createCalcEngine(print, { now: () => date });
	engine.recalculateFrom(changed);
	return engine.stopped ? workbook : print;
}
