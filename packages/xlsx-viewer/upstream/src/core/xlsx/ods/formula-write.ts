// Excel formula text to OpenFormula. Names Excel added after 2007 take the `COM.MICROSOFT.` prefix
// as Excel's own .ods export writes them; a formula using syntax OpenFormula has no equal for
// (table references, field access, the spill operator) returns undefined so the cell is saved as
// its cached value.
import { FormulaError } from '../formula/ast';
import { rangeContains } from '../address';
import { resolveTableReferences } from '../formula/structured-to-a1';
import type { Table, Workbook, Worksheet } from '../model';
import { tokenize, type Token } from '../formula/tokenizer';
import { odfFunctionName } from './function-names';

/** A database range has no Excel column selectors. Preserve the formula against
 * its current cells, including relative rows in calculated columns. */
export function tableFormulas(book: Workbook, loss: Set<string>) {
	const tables = new Map<string, { table: Table; tableSheet: string }>();
	for (const sheet of book.sheets) {
		for (const table of sheet.tables) {
			const target = { table, tableSheet: sheet.name };
			tables.set(table.name.toLowerCase(), target);
			tables.set(table.displayName.toLowerCase(), target);
		}
	}
	return (text: string, sheet?: Worksheet, row?: number, col?: number) => {
		if (!tables.size) return text;
		const rewritten = resolveTableReferences(text, (name) => {
			let target = tables.get(name);
			if (!name && sheet && row !== undefined && col !== undefined) {
				const table = sheet.tables.find((item) => rangeContains(item.range, { row, col }));
				if (table) target = { table, tableSheet: sheet.name };
			}
			if (!target) return undefined;
			return {
				...target,
				formulaSheet: sheet?.name ?? '',
				...(row === undefined ? {} : { row }),
			};
		});
		if (rewritten !== text) {
			loss.add('Table formulas use cell references in .ods and do not expand with the table.');
			if (rewritten.includes('#REF!') && !text.includes('#REF!')) return text;
		}
		return rewritten;
	};
}

export const sheetRef = (sheet: string | undefined): string =>
	sheet === undefined
		? '.'
		: `${sheet.includes("'") || /[^A-Za-z0-9_]/.test(sheet) ? `'${sheet.replace(/'/g, "''")}'` : sheet}.`;

function reference(token: Token): string | undefined {
	const prefix = token.prefix;
	if (prefix?.book || prefix?.sheet2) return undefined;
	const text = token.text.slice(prefix?.text.length ?? 0);
	if (text.toUpperCase() === '#REF!') return '#REF!';
	if (token.spill || !token.ref) return undefined;
	const [a, b] = text.split(':');
	const first = `${sheetRef(prefix?.sheet)}${a}`;
	return b === undefined ? `[${first}]` : `[${first}:.${b}]`;
}

/** Argument counts of the call whose function token is at `at` (the `(` follows it). */
function argumentCount(tokens: Token[], at: number): number {
	let depth = 0;
	let braces = 0;
	let count = 0;
	let any = false;
	for (let i = at + 1; i < tokens.length; i++) {
		const t = tokens[i] as Token;
		if (t.kind === 'open') depth++;
		else if (t.kind === 'close') {
			depth--;
			if (depth === 0) return any ? count + 1 : 0;
		} else if (t.kind === 'lbrace') braces++;
		else if (t.kind === 'rbrace') braces--;
		else if (t.kind === 'comma' && depth === 1 && braces === 0) count++;
		if (depth >= 1 && t.kind !== 'ws' && !(depth === 1 && t.kind === 'open')) any = true;
	}
	return count + 1;
}

const OPERAND_END = new Set(['ref', 'name', 'close']);
const OPERAND_START = new Set(['ref', 'name', 'open']);

/** The OpenFormula text (without `of:=`) of an Excel formula, or undefined. */
export function excelToOpenFormula(formula: string): string | undefined {
	let tokens: Token[];
	try {
		tokens = tokenize(formula);
	} catch (error) {
		if (error instanceof FormulaError) return undefined;
		throw error;
	}
	let out = '';
	let array = 0;
	// What each open parenthesis belongs to: a function call or a plain group (where `,` unites).
	const groups: boolean[] = [];
	let afterFunction = false;
	// BETA.DIST(x,a,b,cumulative) gets the bounds ODFF spells out: BETADIST(x;a;b;0;1;cumulative).
	const beta: { level: number; commas: number }[] = [];
	let previous: Token['kind'] | undefined;
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i] as Token;
		switch (token.kind) {
			case 'ref': {
				const ref = reference(token);
				if (ref === undefined) return undefined;
				out += ref;
				break;
			}
			case 'name':
				if (token.prefix) return undefined;
				out += `$$${token.text.replace(/^_xlpm\./, '')}`;
				break;
			case 'structured':
			case 'field':
				return undefined;
			case 'func': {
				const name = String(token.value);
				const upper = name.toUpperCase().replace(/^_XLFN\.(?:_XLWS\.)?/, '');
				const mapped = odfFunctionName(upper, name, argumentCount(tokens, i));
				if (!mapped) return undefined;
				out += mapped.name;
				afterFunction = true;
				if (upper === 'BETA.DIST' && argumentCount(tokens, i) === 4)
					beta.push({ level: groups.length, commas: 0 });
				break;
			}
			case 'open':
				groups.push(afterFunction);
				afterFunction = false;
				out += '(';
				break;
			case 'close':
				groups.pop();
				if (beta[beta.length - 1]?.level === groups.length) beta.pop();
				out += ')';
				break;
			case 'comma':
				if (array) out += ';';
				else if (groups[groups.length - 1] === false) out += '~';
				else {
					const open = beta[beta.length - 1];
					if (open?.level === groups.length - 1 && ++open.commas === 3) out += ';0;1';
					out += ';';
				}
				break;
			case 'semicolon':
				out += array ? '|' : ';';
				break;
			case 'lbrace':
				array++;
				out += '{';
				break;
			case 'rbrace':
				array = Math.max(0, array - 1);
				out += '}';
				break;
			case 'ws': {
				if (token.text === '=') break;
				// A space between two operands is the intersection operator.
				const after = tokens.slice(i + 1, i + 3).find((t) => t.kind !== 'ws');
				const operator =
					previous && after && OPERAND_END.has(previous) && OPERAND_START.has(after.kind);
				out += operator ? '!' : token.text;
				break;
			}
			default:
				out += token.text;
		}
		if (token.kind !== 'ws') previous = token.kind;
	}
	return out;
}
