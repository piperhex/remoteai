import { formatAddress, parseAddress, type CellAddress } from '../address';
import { translateFormula } from '../formula/transform';
import type { ConditionalRule, DifferentialStyle, TimePeriod } from '../model';
import { openFormulaToExcel } from './formula-read';
import { excelToOpenFormula } from './formula-write';
import { comparisonOperator, comparisons, operands } from './validation-condition';

const SIMPLE = {
	duplicateValues: 'duplicate',
	uniqueValues: 'unique',
	containsErrors: 'is-error',
	notContainsErrors: 'is-no-error',
} as const;
const TEXT = {
	beginsWith: 'begins-with',
	endsWith: 'ends-with',
	containsText: 'contains-text',
	notContainsText: 'not-contains-text',
} as const;
export const dates: Record<TimePeriod, string> = {
	today: 'today',
	yesterday: 'yesterday',
	tomorrow: 'tomorrow',
	last7Days: 'last-7-days',
	thisWeek: 'this-week',
	lastWeek: 'last-week',
	nextWeek: 'next-week',
	thisMonth: 'this-month',
	lastMonth: 'last-month',
	nextMonth: 'next-month',
};

type StyledRule = Extract<ConditionalRule, { style: DifferentialStyle }>;

/** Calc stores relative references against the rule's source address. Excel uses the range origin. */
export function readValue(
	raw: string,
	source: string | undefined,
	anchor: CellAddress,
	style: DifferentialStyle,
	priority: number,
): StyledRule | undefined {
	const base = source ? parseAddress(source.slice(source.lastIndexOf('.') + 1)) : anchor;
	if (!base) return undefined;
	const formula = (value: string): string | undefined => {
		const expression = openFormulaToExcel(value.trim());
		if (!expression) return undefined;
		if (base.row === anchor.row && base.col === anchor.col) return expression;
		try {
			return translateFormula(expression, anchor.row - base.row, anchor.col - base.col);
		} catch {
			return undefined;
		}
	};
	for (const type of Object.keys(SIMPLE) as (keyof typeof SIMPLE)[])
		if (raw === SIMPLE[type]) return { type, priority, style };
	const average = /^(above|below)(-equal)?-average$/.exec(raw);
	if (average)
		return {
			type: 'aboveAverage',
			style,
			priority,
			...(average[1] === 'below' ? { below: true } : {}),
			...(average[2] ? { equalAverage: true } : {}),
		};
	const comparison = /^(<=|>=|!=|<>|=|<|>)([\s\S]+)$/.exec(raw);
	if (comparison) {
		const operator = comparisonOperator(comparison[1]!);
		const value = formula(comparison[2]!);
		if (operator && value) return { type: 'cellIs', operator, formulas: [value], priority, style };
		return undefined;
	}
	const call = /^([a-z0-9-]+)\(([\s\S]*)\)$/.exec(raw);
	if (!call) return undefined;
	const name = call[1]!;
	const args = operands(call[2]!);
	if (name === 'between' || name === 'not-between') {
		if (args.length !== 2) return undefined;
		const [a, b] = args.map(formula);
		if (!a || !b) return undefined;
		return {
			type: 'cellIs',
			operator: name === 'between' ? 'between' : 'notBetween',
			formulas: [a, b],
			priority,
			style,
		};
	}
	const [arg] = args;
	if (args.length !== 1 || !arg) return undefined;
	if (name === 'formula-is') {
		const expression = formula(arg);
		if (expression) return { type: 'expression', formula: expression, priority, style };
	}
	const rank = /^(top|bottom)-(elements|percent)$/.exec(name);
	if (
		rank &&
		/^\d+$/.test(arg) &&
		Number(arg) > 0 &&
		Number(arg) <= (rank[2] === 'percent' ? 100 : 1000)
	)
		return {
			type: 'top10',
			rank: Number(arg),
			priority,
			style,
			...(rank[1] === 'bottom' ? { bottom: true } : {}),
			...(rank[2] === 'percent' ? { percent: true } : {}),
		};
	for (const type of Object.keys(TEXT) as (keyof typeof TEXT)[]) {
		if (name !== TEXT[type] || !/^"(?:[^"]|"")*"$/.test(arg)) continue;
		return { type, text: arg.slice(1, -1).replace(/""/g, '"'), priority, style };
	}
	return undefined;
}

export function writeValue(rule: StyledRule, anchor: CellAddress): string | undefined {
	switch (rule.type) {
		case 'cellIs': {
			const [a, b] = rule.formulas.map(excelToOpenFormula);
			if (!a) return undefined;
			if (rule.operator === 'between' || rule.operator === 'notBetween')
				return b ? `${rule.operator === 'between' ? '' : 'not-'}between(${a},${b})` : undefined;
			return comparisons[rule.operator] + a;
		}
		case 'expression': {
			const expression = excelToOpenFormula(rule.formula);
			return expression ? `formula-is(${expression})` : undefined;
		}
		case 'containsBlanks':
		case 'notContainsBlanks':
			return `formula-is(LEN(TRIM([.${formatAddress(anchor)}]))${rule.type === 'containsBlanks' ? '=' : '>'}0)`;
		case 'top10':
			return `${rule.bottom ? 'bottom' : 'top'}-${rule.percent ? 'percent' : 'elements'}(${rule.rank})`;
		case 'aboveAverage':
			if (rule.stdDev) return undefined;
			return `${rule.below ? 'below' : 'above'}${rule.equalAverage ? '-equal' : ''}-average`;
		case 'timePeriod':
			return undefined;
		case 'beginsWith':
		case 'endsWith':
		case 'containsText':
		case 'notContainsText':
			return `${TEXT[rule.type]}("${rule.text.replace(/"/g, '""')}")`;
		default:
			return SIMPLE[rule.type];
	}
}
