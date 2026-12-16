import { parseXml } from '../../xml';
import { cellKey, parseAddress } from '../address';
import { getCell } from '../cells';
import { FormulaError } from '../formula/ast';
import { parseFormula } from '../formula/parser';
import { tokenize } from '../formula/tokenizer';
import type { Cell, Workbook, Worksheet } from '../model';
import { fromStoredParameters, toStoredSyntax } from '../read/formula-storage';
import { stripFuturePrefixes } from '../read/formula-text';
import type { SourceIndex } from '../read/package';
import { att, xChildren, xFirst } from '../read/xml-util';

function formulaCaption(
	{ formula, arrayRange, dynamicArray }: Cell,
	raw?: string,
): string | undefined {
	if (formula === undefined) return undefined;
	const stored = raw === undefined ? toStoredSyntax(formula) : fromStoredParameters(raw);
	let inArrayConstant = false;
	const caption = tokenize(stored)
		.map((token) => {
			if (token.kind === 'lbrace') inArrayConstant = true;
			if (token.kind === 'rbrace') inArrayConstant = false;
			if (token.kind === 'bool' && !inArrayConstant) return `${token.text.toUpperCase()}()`;
			if (token.kind === 'func') {
				const name = token.text.replace(/^(?:_xlfn\.)?(?:_xlws\.)?/iu, '');
				if (/^(?:SINGLE|ANCHORARRAY)$/iu.test(name)) return `_xlfn.${name.toLowerCase()}`;
				return name;
			}
			return token.text;
		})
		.join('');
	return arrayRange || dynamicArray ? `{=${caption}}` : `=${caption}`;
}

function directFormulaTarget(workbook: Workbook, sheet: Worksheet, formula: string) {
	const call = parseFormula(formula);
	if (call.type !== 'call' || call.args.length !== 1) return;
	const ref = call.args[0];
	if (ref?.type !== 'ref' || ref.ref?.kind !== 'cell' || ref.prefix?.book || ref.prefix?.sheet2)
		return;
	const targetSheet = ref.prefix
		? workbook.sheets.find(({ name }) => name.toLowerCase() === ref.prefix?.sheet.toLowerCase())
		: sheet;
	if (!targetSheet) return;
	const { row, col } = ref.ref.start;
	const cell = getCell(targetSheet, row, col);
	return cell ? { sheet: targetSheet, row, col, cell } : undefined;
}

/** Resolve the sole cell argument of an already identified reference function. */
export function calcDirectFormulaCell(workbook: Workbook, sheet: Worksheet, formula: string) {
	return directFormulaTarget(workbook, sheet, formula)?.cell;
}

function readStorageOperators(source: SourceIndex, part: string): Map<number, string> {
	const result = new Map<number, string>();
	const xml = source.text(part);
	if (!xml) return result;
	const data = xFirst(parseXml(xml).documentElement, 'sheetData');
	if (!data) return result;
	for (const row of xChildren(data, 'row')) {
		for (const cell of xChildren(row, 'c')) {
			const formula = xFirst(cell, 'f')?.textContent;
			if (!formula || !/_xlfn\.(?:anchorarray|single)\s*\(/iu.test(formula)) continue;
			const address = parseAddress(att(cell, 'r') ?? '');
			if (address) result.set(cellKey(address.row, address.col), formula);
		}
	}
	return result;
}

type FormulaTarget = NonNullable<ReturnType<typeof directFormulaTarget>>;

/** Calc prints the imported formula syntax while retaining the original operator arguments. */
export function calcFormulaCaptions(workbook: Workbook, source?: SourceIndex) {
	const operators = new Map<string, Map<number, string>>();
	const caption = ({ sheet, row, col, cell }: FormulaTarget) => {
		let raw: string | undefined;
		const part = sheet.partName;
		if (source && part && cell.formula && /[#@]|ANCHORARRAY|SINGLE/iu.test(cell.formula)) {
			let stored = operators.get(part);
			if (!stored) {
				stored = readStorageOperators(source, part);
				operators.set(part, stored);
			}
			const candidate = stored.get(cellKey(row, col));
			if (candidate && stripFuturePrefixes(candidate) === cell.formula) raw = candidate;
		}
		return formulaCaption(cell, raw);
	};
	return (sheet: Worksheet, row: number, col: number): string | undefined => {
		const cell = getCell(sheet, row, col);
		if (cell?.formula === undefined) return undefined;
		try {
			if (sheet.view.showFormulas) return caption({ sheet, row, col, cell });
			if (typeof cell.value !== 'string' || !/^FORMULATEXT\s*\(/iu.test(cell.formula)) return;
			const target = directFormulaTarget(workbook, sheet, cell.formula);
			return target && caption(target);
		} catch (error) {
			if (!(error instanceof FormulaError)) throw error;
			return undefined;
		}
	};
}
