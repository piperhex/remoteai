// ODF 1.3 part 3, table:condition. Operands use the same OpenFormula conversion as cells.
import type { DataValidation, ValidationType } from '../model';
import type { FilterOperator } from '../model-filter';
import { openFormulaToExcel } from './formula-read';
import { excelToOpenFormula } from './formula-write';

export const comparisons: Record<FilterOperator, string> = {
	equal: '=',
	notEqual: '!=',
	lessThan: '<',
	lessThanOrEqual: '<=',
	greaterThan: '>',
	greaterThanOrEqual: '>=',
};

export function comparisonOperator(symbol: string): FilterOperator | undefined {
	if (symbol === '<>') return 'notEqual';
	return (Object.keys(comparisons) as FilterOperator[]).find((op) => comparisons[op] === symbol);
}

const types = {
	whole: 'whole-number',
	decimal: 'decimal-number',
	date: 'date',
	time: 'time',
};

/** Split only outside strings, quoted sheet names, references, arrays and nested calls. */
export function operands(source: string): string[] {
	let depth = 0;
	let quote = '';
	let start = 0;
	const parts: string[] = [];
	for (let i = 0; i < source.length; i++) {
		const ch = source.charAt(i);
		if (quote) {
			if (ch === quote) quote = '';
		} else if (ch === '"' || ch === "'") quote = ch;
		else if ('([{'.includes(ch)) depth++;
		else if (')]}'.includes(ch)) depth--;
		else if (!depth && (ch === ';' || ch === ',')) {
			parts.push(source.slice(start, i).trim());
			start = i + 1;
		}
		if (depth < 0) return [];
	}
	if (quote || depth) return [];
	parts.push(source.slice(start).trim());
	return parts;
}

const literal = /^"((?:[^"]|"")*)"$/;

function listFormula(source: string): string | undefined {
	const parts = operands(source);
	if (!parts.length) return undefined;
	if (parts.length === 1 && !literal.test(source)) return openFormulaToExcel(source);
	const items: string[] = [];
	for (const part of parts) {
		const item = literal.exec(part)?.[1];
		// Excel treats a comma inside an inline choice as a new choice.
		if (item === undefined || item.includes(',')) return undefined;
		items.push(item);
	}
	return `"${items.join(',')}"`;
}

export function readCondition(raw: string): DataValidation | undefined {
	if (!raw.trim()) return { type: 'none', ranges: [] };
	const condition = raw.trim().replace(/^(?:of|oooc):=?\s*/i, '');
	const single = /^(cell-content-is-in-list|is-true-formula)\((.*)\)$/is.exec(condition);
	if (single) {
		const list = single[1]?.toLowerCase() === 'cell-content-is-in-list';
		const body = (single[2] ?? '').trim();
		const formula1 = list ? listFormula(body) : openFormulaToExcel(body);
		return formula1 ? { type: list ? 'list' : 'custom', ranges: [], formula1 } : undefined;
	}
	let type: ValidationType = 'textLength';
	let expression = condition;
	const prefix = /^cell-content-is-(whole-number|decimal-number|date|time)\(\)\s+and\s+/i.exec(
		condition,
	);
	if (prefix) {
		const kind = (Object.keys(types) as (keyof typeof types)[]).find(
			(key) => types[key] === prefix[1]?.toLowerCase(),
		);
		if (!kind) return undefined;
		type = kind;
		expression = condition.slice(prefix[0].length);
	}
	const stem = type === 'textLength' ? 'cell-content-text-length' : 'cell-content';
	if (!expression.toLowerCase().startsWith(stem)) return undefined;
	const test = expression.slice(stem.length);
	const between = /^-is-(not-)?between\((.*)\)$/is.exec(test);
	if (between) {
		const parts = operands(between[2] ?? '');
		if (parts.length !== 2) return undefined;
		const [formula1, formula2] = parts.map(openFormulaToExcel);
		if (!formula1 || !formula2) return undefined;
		return {
			type,
			ranges: [],
			operator: between[1] ? 'notBetween' : 'between',
			formula1,
			formula2,
		};
	}
	const comparison = /^\(\)\s*(<=|>=|!=|<>|=|<|>)\s*(\S.*)$/s.exec(test);
	const operator = comparisonOperator(comparison?.[1] ?? '');
	const formula1 = comparison && openFormulaToExcel(comparison[2] ?? '');
	return operator && formula1 ? { type, ranges: [], operator, formula1 } : undefined;
}

export function writeCondition(rule: DataValidation): string | undefined {
	const { type, operator = 'between' } = rule;
	if (type === 'none') return '';
	const first = rule.formula1?.replace(/^=/, '').trim();
	if (!first) return undefined;
	if (type === 'list') {
		const items = literal.exec(first)?.[1];
		const list =
			items === undefined
				? excelToOpenFormula(first)
				: items
						.split(',')
						.map((s) => `"${s}"`)
						.join(';');
		return list ? `of:cell-content-is-in-list(${list})` : undefined;
	}
	const a = excelToOpenFormula(first);
	if (!a) return undefined;
	if (type === 'custom') return `of:is-true-formula(${a})`;
	const stem =
		type === 'textLength'
			? 'of:cell-content-text-length'
			: `of:cell-content-is-${types[type]}() and cell-content`;
	if (operator === 'between' || operator === 'notBetween') {
		const b = rule.formula2 && excelToOpenFormula(rule.formula2);
		return b ? `${stem}-is-${operator === 'between' ? '' : 'not-'}between(${a},${b})` : undefined;
	}
	return comparisons[operator] ? `${stem}()${comparisons[operator]}${a}` : undefined;
}
