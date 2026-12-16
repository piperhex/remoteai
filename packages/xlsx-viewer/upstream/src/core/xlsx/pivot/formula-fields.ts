// Calculated fields (`cacheField/@formula`, ECMA-376 Part 1, 18.10.1.3): a formula over the
// source fields, evaluated per report cell with every field reference replaced by the sum of
// that field's values in the cell. Excel does the same for subtotals and grand totals, and for
// an empty intersection evaluates the formula with zeros (measured in Excel 16,
// `__fixtures__/excel-pivot-calc-*.xlsx`).
import { FormulaError, normalizeLocalName, type FormulaAst } from '../formula/ast';
import type { EvalHost, Frame } from '../formula/context';
import { withDateSystem } from '../formula/date-serial';
import { evaluateNode } from '../formula/evaluator';
import { parseFormula } from '../formula/parser';
import {
	ErrorSignal,
	ERR,
	Matrix,
	RefValue,
	withFormulaBudget,
	type Value,
} from '../formula/values';
import type { CellValue, PivotFormulaField, PivotTable, Workbook } from '../model';
import { aggregateValues } from './measures';

/** A parsed calculated field: its syntax tree and the field names it reads (upper case). */
interface Compiled {
	ast: FormulaAst;
	/** Upper-case name in the formula to the field it names. */
	refs: Map<string, string>;
}

const PLACEHOLDER = '__PIVOTFIELD';
const MAX_FORMULA = 8192;

/**
 * Replaces quoted field names (`'Unit Price'`) outside string literals with placeholder names
 * the formula parser reads as names; returns the rewritten text and the placeholders' fields.
 */
function unquote(formula: string): { text: string; quoted: Map<string, string> } {
	const quoted = new Map<string, string>();
	let text = '';
	for (let i = 0; i < formula.length; i++) {
		const ch = formula[i]!;
		if (ch === '"') {
			const end = formula.indexOf('"', i + 1);
			// A doubled quote continues the literal.
			let close = end;
			while (close !== -1 && formula[close + 1] === '"') close = formula.indexOf('"', close + 2);
			if (close === -1) throw new FormulaError('Unterminated string');
			text += formula.slice(i, close + 1);
			i = close;
		} else if (ch === "'") {
			let name = '';
			let j = i + 1;
			for (; j < formula.length; j++) {
				if (formula[j] === "'") {
					if (formula[j + 1] === "'") {
						name += "'";
						j++;
						continue;
					}
					break;
				}
				name += formula[j];
			}
			if (j >= formula.length) throw new FormulaError('Unterminated field name');
			const key = `${PLACEHOLDER}${quoted.size}`;
			quoted.set(key, name);
			text += key;
			i = j;
		} else text += ch;
	}
	return { text, quoted };
}

/** Rejects references, tables, arrays and lambdas; collects the field names. */
function collect(node: FormulaAst, names: string[]): boolean {
	switch (node.type) {
		case 'number':
		case 'string':
		case 'boolean':
		case 'error':
		case 'missing':
			return true;
		case 'name':
			if (node.prefix) return false;
			names.push(node.name);
			return true;
		case 'unary':
		case 'percent':
			return node.type === 'unary' && node.op === '@' ? false : collect(node.operand, names);
		case 'binary':
			return collect(node.left, names) && collect(node.right, names);
		case 'call':
			return (
				!/^(LAMBDA|LET|INDIRECT|OFFSET)$/.test(node.name) &&
				node.args.every((arg) => collect(arg, names))
			);
		default:
			return false;
	}
}

const cache = new Map<string, Compiled | null>();

/** Parses a calculated field over the given field names, or null when Excel could not store it. */
export function compilePivotFormula(formula: string, fields: readonly string[]): Compiled | null {
	const key = `${fields.join('\u0000')}\u0001${formula}`;
	if (cache.has(key)) return cache.get(key)!;
	let compiled: Compiled | null = null;
	try {
		if (formula.length <= MAX_FORMULA) {
			const { text, quoted } = unquote(formula.replace(/^=/, ''));
			const ast = parseFormula(text);
			const names: string[] = [];
			const byName = new Map(fields.map((field) => [field.toUpperCase(), field]));
			if (collect(ast, names)) {
				const refs = new Map<string, string>();
				const ok = names.every((name) => {
					const upper = normalizeLocalName(name);
					const field = quoted.get(name) ?? byName.get(upper);
					const target = field === undefined ? undefined : byName.get(field.toUpperCase());
					if (target !== undefined) refs.set(upper, target);
					return target !== undefined;
				});
				if (ok) compiled = { ast, refs };
			}
		}
	} catch {
		compiled = null;
	}
	if (cache.size > 256) cache.clear();
	cache.set(key, compiled);
	return compiled;
}

const NO_WORKBOOK = { sheets: [], definedNames: [], date1904: false } as unknown as Workbook;

/** A host with no cells: a calculated field reads only the field totals in its scope. */
const host: EvalHost = {
	workbook: NO_WORKBOOK,
	readCell: () => null,
	forEachStored: () => undefined,
	bounds: () => ({ rows: 0, cols: 0 }),
	spillRange: () => undefined,
	cellFormula: () => undefined,
	parse: (formula) => {
		try {
			return parseFormula(formula);
		} catch (e) {
			return e instanceof FormulaError ? e : new FormulaError(String(e));
		}
	},
	now: () => new Date(),
	random: () => Math.random(),
};

const allNames = (pivot: Pick<PivotTable, 'fields' | 'formulaFields'>) => [
	...pivot.fields,
	...(pivot.formulaFields ?? []).map((field) => field.name),
];

/** Whether the Calculated Field command can add or change a calculated field. */
export const supportsPivotFormulaField = (pivot: PivotTable): boolean =>
	!pivot.fieldSubtotals?.some(({ functions }) => functions.length);

/** How a field is written in a calculated field formula: quoted unless it reads as a name. */
export const pivotFormulaReference = (field: string): string =>
	/^[A-Za-z_][A-Za-z0-9_.]*$/.test(field) && compilePivotFormula(field, [field])
		? field
		: `'${field.replaceAll("'", "''")}'`;

/** The calculated field a value field shows, if it shows one. */
export const pivotFormulaField = (
	pivot: Pick<PivotTable, 'formulaFields'>,
	name: string,
): PivotFormulaField | undefined => pivot.formulaFields?.find((field) => field.name === name);

/**
 * Checks names, formulas and references: each formula parses, names only source fields and other
 * calculated fields, and no calculated field reaches itself.
 */
export function validatePivotFormulaFields(
	pivot: Pick<
		PivotTable,
		'fields' | 'formulaFields' | 'calculatedField' | 'fieldGroups' | 'fieldSubtotals'
	>,
): void {
	const list = pivot.formulaFields;
	if (!list) return;
	// Custom subtotal functions would summarize a field that has no records. Date group fields
	// sit between the source and calculated cache fields, which the writers keep in order.
	if (pivot.fieldSubtotals?.some(({ functions }) => functions.length))
		throw new Error('Calculated fields need a PivotTable without custom subtotals.');
	const names = allNames(pivot);
	const upper = names.map((name) => name.toUpperCase());
	if (
		!Array.isArray(list) ||
		!list.length ||
		list.length > 255 ||
		pivot.calculatedField ||
		new Set(upper).size !== upper.length ||
		list.some(
			(field) =>
				typeof field?.name !== 'string' ||
				!field.name.trim() ||
				field.name.length > 255 ||
				typeof field.formula !== 'string' ||
				!compilePivotFormula(field.formula, names),
		)
	)
		throw new Error('Enter a unique name and a formula over the PivotTable fields.');
	const visiting = new Set<string>();
	const done = new Set<string>();
	const visit = (name: string): void => {
		const field = pivotFormulaField(pivot, name);
		if (!field || done.has(name)) return;
		if (visiting.has(name)) throw new Error('A calculated field cannot refer to itself.');
		visiting.add(name);
		for (const ref of compilePivotFormula(field.formula, names)!.refs.values()) visit(ref);
		visiting.delete(name);
		done.add(name);
	};
	for (const field of list) visit(field.name);
}

function scalar(value: Value): CellValue {
	if (value instanceof Matrix || value instanceof RefValue) return ERR.VALUE;
	if (typeof value === 'number' && !Number.isFinite(value)) return ERR.NUM;
	return value as CellValue;
}

/** The value of a calculated field over the records of one report cell. */
export function pivotFormulaValue(
	pivot: Pick<PivotTable, 'fields' | 'formulaFields'>,
	records: readonly CellValue[][],
	name: string,
	depth = 0,
): CellValue {
	const field = pivotFormulaField(pivot, name);
	const compiled = field && compilePivotFormula(field.formula, allNames(pivot));
	if (!compiled || depth > 64) return ERR.REF;
	const scope = new Map<string, Value>();
	for (const [upper, target] of compiled.refs) {
		const index = pivot.fields.indexOf(target);
		const total =
			index >= 0
				? (aggregateValues(records, index, 'sum') ?? 0)
				: pivotFormulaValue(pivot, records, target, depth + 1);
		scope.set(upper, total);
	}
	return evaluatePivotFormula(compiled.ast, scope);
}

/** The names a pivot formula reads, or null when it uses references, arrays or lambdas. */
export function pivotFormulaNames(ast: FormulaAst): string[] | null {
	const names: string[] = [];
	return collect(ast, names) ? names : null;
}

/** Evaluates a pivot formula with no cells: every name it reads is bound in `scope` (upper case). */
export function evaluatePivotFormula(ast: FormulaAst, scope: Map<string, Value>): CellValue {
	const frame: Frame = { host, sheet: 0, row: 0, col: 0, scope, depth: 0, root: ast };
	return withDateSystem(false, () =>
		withFormulaBudget(() => {
			try {
				return scalar(evaluateNode(ast, frame));
			} catch (e) {
				return e instanceof ErrorSignal ? e.value : ERR.VALUE;
			}
		}),
	);
}
