// Error Checking: the background rules Excel marks with a green triangle, as an ordered list of
// issues a dialog can walk through (Next / Previous / Ignore Error).
import {
	cellKey,
	MAX_COL,
	MAX_ROW,
	normalizeRange,
	rangeContains,
	rangesIntersect,
	type CellRange,
} from '../address';
import { forEachCellInRange } from '../cells';
import { listItemMatches, listSource, type ListItem } from '../edit/validation-list';
import { safeTokens } from '../formula/ref-text';
import { translateFormula } from '../formula/transform';
import { parseNumberText } from '../formula/text-number';
import {
	isCellError,
	type Cell,
	type CellValue,
	type DataValidation,
	type IgnoredError,
	type IgnoredErrorFlag,
	type Workbook,
	type Worksheet,
} from '../model';
import { styleAt } from '../styles';
import { type CellRef, formulaReferences } from './trace';

export type ErrorRule =
	| 'error-value'
	| 'two-digit-text-year'
	| 'inconsistent-formula'
	| 'omits-adjacent-cells'
	| 'number-as-text'
	| 'unlocked-formula'
	| 'empty-cell-reference'
	| 'list-data-validation'
	| 'calculated-column';

export const ERROR_RULES: readonly ErrorRule[] = [
	'error-value',
	'calculated-column',
	'two-digit-text-year',
	'number-as-text',
	'inconsistent-formula',
	'omits-adjacent-cells',
	'unlocked-formula',
	'empty-cell-reference',
	'list-data-validation',
];

/** The rules Excel has on by default (references to empty cells is off). */
export const DEFAULT_ERROR_RULES: readonly ErrorRule[] = ERROR_RULES.filter(
	(rule) => rule !== 'empty-cell-reference',
);

/** The  flag that switches each rule off for a range. */
export const RULE_FLAG: Readonly<Record<ErrorRule, IgnoredErrorFlag>> = {
	'error-value': 'evalError',
	'calculated-column': 'calculatedColumn',
	'two-digit-text-year': 'twoDigitTextYear',
	'number-as-text': 'numberStoredAsText',
	'inconsistent-formula': 'formula',
	'omits-adjacent-cells': 'formulaRange',
	'unlocked-formula': 'unlockedFormula',
	'empty-cell-reference': 'emptyCellReference',
	'list-data-validation': 'listDataValidation',
};

export interface ErrorIssue extends CellRef {
	rule: ErrorRule;
	/** The error shown (#DIV/0!) for error-value. */
	code?: string;
}

/** The sheet's ignored-error list with the issue added (Ignore Error), for `setIgnoredErrors`. */
export function withIgnoredError(workbook: Workbook, issue: ErrorIssue): IgnoredError[] {
	const list = structuredClone(workbook.sheets[issue.sheet]?.ignoredErrors ?? []);
	const flag = RULE_FLAG[issue.rule];
	const range = {
		start: { row: issue.row, col: issue.col },
		end: { row: issue.row, col: issue.col },
	};
	const same = list.find((e) => e.flags.length === 1 && e.flags[0] === flag);
	if (same) same.ranges.push(range);
	else list.push({ ranges: [range], flags: [flag] });
	return list;
}

const normal = (formula: string): string => formula.replace(/\s+/g, '').toUpperCase();

const isAsciiLetter = (c: number): boolean => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isDigitCode = (c: number): boolean => c >= 48 && c <= 57;
const isWordChar = (c: number): boolean =>
	isAsciiLetter(c) || isDigitCode(c) || c === 95 || c === 46;

/** Fast R1C1-relative signature for formulas without quotes, sheets, brackets, ranges or errors. */
function fastFormulaSignature(
	formula: string,
	cellRow: number,
	cellCol: number,
): string | undefined {
	const len = formula.length;
	let out = '';
	let i = 0;
	while (i < len) {
		const c = formula.charCodeAt(i);
		if (c <= 32) {
			i++;
			continue;
		}
		if (
			c === 34 ||
			c === 39 ||
			c === 91 ||
			c === 33 ||
			c === 58 ||
			c === 35 ||
			c === 64 ||
			c === 123
		)
			return undefined;
		if (c === 36 || isAsciiLetter(c)) {
			// Check whether this starts a standalone A1 cell reference.
			const prev = i > 0 ? formula.charCodeAt(i - 1) : 0;
			let j = i;
			let colAbs = false;
			if (c === 36) {
				colAbs = true;
				j++;
			}
			let col = 0;
			let letters = 0;
			while (j < len && letters < 3) {
				const ch = formula.charCodeAt(j);
				if (ch >= 65 && ch <= 90) col = col * 26 + (ch - 64);
				else if (ch >= 97 && ch <= 122) col = col * 26 + (ch - 96);
				else break;
				letters++;
				j++;
			}
			if (letters > 0 && !isWordChar(prev)) {
				let rowAbs = false;
				if (j < len && formula.charCodeAt(j) === 36) {
					rowAbs = true;
					j++;
				}
				const digitStart = j;
				let row = 0;
				while (j < len) {
					const ch = formula.charCodeAt(j);
					if (ch < 48 || ch > 57) break;
					row = row * 10 + (ch - 48);
					j++;
				}
				const digits = j - digitStart;
				const next = j < len ? formula.charCodeAt(j) : 0;
				if (
					digits > 0 &&
					digits <= 7 &&
					next !== 40 &&
					!isWordChar(next) &&
					col >= 1 &&
					col <= MAX_COL + 1 &&
					row >= 1 &&
					row <= MAX_ROW + 1
				) {
					const c0 = col - 1;
					const r0 = row - 1;
					out += `\0${colAbs ? 'C' : 'c'}${colAbs ? c0 : c0 - cellCol},${rowAbs ? 'R' : 'r'}${rowAbs ? r0 : r0 - cellRow}\0`;
					i = j;
					continue;
				}
			}
			// Not a cell reference: copy identifier/character uppercased.
			if (c >= 97 && c <= 122) out += String.fromCharCode(c - 32);
			else out += formula[i]!;
			i++;
			continue;
		}
		out += formula[i]!;
		i++;
	}
	return out;
}

/** Canonical relative signature of `formula` at `(row, col)` so consistent neighbors match in O(1). */
function formulaSignature(formula: string, cellRow: number, cellCol: number): string {
	const fast = fastFormulaSignature(formula, cellRow, cellCol);
	if (fast !== undefined) return fast;
	const tokens = safeTokens(formula);
	if (!tokens) return normal(formula);
	let out = '';
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]!;
		if (token.kind === 'ws') continue;
		if (token.kind === 'ref' && token.ref) {
			const spec = token.ref;
			const pfx = (token.prefix?.text ?? '').toUpperCase();
			const s = spec.start;
			const e = spec.end;
			const sc = spec.kind === 'rows' ? '' : s.colAbs ? `C${s.col}` : `c${s.col - cellCol}`;
			const sr = spec.kind === 'cols' ? '' : s.rowAbs ? `R${s.row}` : `r${s.row - cellRow}`;
			if (spec.kind === 'cell') {
				out += `\0${pfx}${sc},${sr}${token.spill ? '#' : ''}\0`;
			} else {
				const ec = spec.kind === 'rows' ? '' : e.colAbs ? `C${e.col}` : `c${e.col - cellCol}`;
				const er = spec.kind === 'cols' ? '' : e.rowAbs ? `R${e.row}` : `r${e.row - cellRow}`;
				out += `\0${pfx}${spec.kind}:${sc},${sr}:${ec},${er}${token.spill ? '#' : ''}\0`;
			}
		} else {
			out += token.text.toUpperCase();
		}
	}
	return out;
}

function inconsistentPairExact(
	rows: Worksheet['rows'],
	row: number,
	col: number,
	mine: string,
	dRow: number,
	dCol: number,
): boolean {
	const fa = rows.get(row - dRow)?.get(col - dCol)?.formula;
	const fb = rows.get(row + dRow)?.get(col + dCol)?.formula;
	if (fa === undefined || fb === undefined) return false;
	const a = normal(translateFormula(fa, dRow, dCol));
	const b = normal(translateFormula(fb, -dRow, -dCol));
	return a === b && a !== mine;
}

function inconsistent(
	rows: Worksheet['rows'],
	row: number,
	col: number,
	formula: string,
	sigCache: Map<number, string>,
): boolean {
	const rowMap = rows.get(row);
	const leftF = rowMap?.get(col - 1)?.formula;
	const rightF = rowMap?.get(col + 1)?.formula;
	const hasHoriz = leftF !== undefined && rightF !== undefined;
	const upF = rows.get(row - 1)?.get(col)?.formula;
	const downF = rows.get(row + 1)?.get(col)?.formula;
	const hasVert = upF !== undefined && downF !== undefined;
	if (!hasHoriz && !hasVert) return false;

	const sigOf = (r: number, c: number, f: string): string => {
		const key = cellKey(r, c);
		let cached = sigCache.get(key);
		if (cached === undefined) {
			cached = formulaSignature(f, r, c);
			sigCache.set(key, cached);
		}
		return cached;
	};
	const mineSig = sigOf(row, col, formula);
	let mineNormal: string | undefined;
	if (hasHoriz) {
		const aSig = sigOf(row, col - 1, leftF);
		const bSig = sigOf(row, col + 1, rightF);
		if (aSig !== mineSig || bSig !== mineSig) {
			if (aSig === bSig) return true;
			mineNormal ??= normal(formula);
			if (inconsistentPairExact(rows, row, col, mineNormal, 0, 1)) return true;
		}
	}
	if (hasVert) {
		const aSig = sigOf(row - 1, col, upF);
		const bSig = sigOf(row + 1, col, downF);
		if (aSig !== mineSig || bSig !== mineSig) {
			if (aSig === bSig) return true;
			mineNormal ??= normal(formula);
			if (inconsistentPairExact(rows, row, col, mineNormal, 1, 0)) return true;
		}
	}
	return false;
}

function omitsAdjacent(workbook: Workbook, at: CellRef, formula: string): boolean {
	if (!formula.includes(':')) return false;
	const ws = workbook.sheets[at.sheet];
	if (!ws) return false;
	const refs = formulaReferences(workbook, formula, at.sheet).filter((r) => r.sheet === at.sheet);
	const covered = (row: number, col: number): boolean =>
		refs.some((r) => rangeContains(r.range, { row, col }));
	const numeric = (row: number, col: number): boolean => {
		if (row < 0 || col < 0 || (row === at.row && col === at.col)) return false;
		return typeof ws.rows.get(row)?.get(col)?.value === 'number' && !covered(row, col);
	};
	return refs.some(({ range }: { range: CellRange }) => {
		const { start, end } = range;
		if (start.row === end.row && start.col === end.col) return false;
		if (start.col === end.col)
			return numeric(start.row - 1, start.col) || numeric(end.row + 1, start.col);
		if (start.row === end.row)
			return numeric(start.row, start.col - 1) || numeric(start.row, end.col + 1);
		return false;
	});
}

/**
 * Cells of calculated table columns whose formula differs from the rest of the column: the
 * column's formula is the one most data rows share (at least two, and more than half).
 */
function calculatedColumnOutliers(
	workbook: Workbook,
	sheet: number,
	scope?: CellRange,
): Set<number> {
	const out = new Set<number>();
	const ws = workbook.sheets[sheet];
	if (!ws?.tables.length) return out;
	for (const table of ws.tables) {
		if (scope && !rangesIntersect(table.range, scope)) continue;
		const first = table.range.start.row + (table.headerRow ? 1 : 0);
		const last = table.range.end.row - (table.totalsRow ? 1 : 0);
		if (last < first) continue;
		for (let col = table.range.start.col; col <= table.range.end.col; col++) {
			if (scope && (col < scope.start.col || col > scope.end.col)) continue;
			const forms = new Map<number, string>();
			const counts = new Map<string, number>();
			for (let row = first; row <= last; row++) {
				const f = ws.rows.get(row)?.get(col)?.formula;
				if (f === undefined) continue;
				const key = formulaSignature(f, row, col);
				forms.set(row, key);
				counts.set(key, (counts.get(key) ?? 0) + 1);
			}
			let mode = '';
			let count = 0;
			for (const [k, c] of counts) {
				if (c > count) {
					mode = k;
					count = c;
				}
			}
			if (count < 2 || count * 2 <= last - first + 1) continue;
			for (let row = first; row <= last; row++) {
				const cell = ws.rows.get(row)?.get(col);
				if (cell && (forms.get(row) ?? undefined) !== mode && (cell.formula || cell.value !== null))
					out.add(cellKey(row, col));
			}
		}
	}
	return out;
}

/** Whether a formula reads a single cell that holds nothing. */
function readsEmptyCell(workbook: Workbook, at: CellRef, formula: string): boolean {
	return formulaReferences(workbook, formula, at.sheet).some(({ sheet, range }) => {
		if (range.start.row !== range.end.row || range.start.col !== range.end.col) return false;
		const cell = workbook.sheets[sheet]?.rows.get(range.start.row)?.get(range.start.col);
		return !cell || (cell.value === null && !cell.formula);
	});
}

const NUMERIC_TWO_DIGIT_DATE = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2})$/;
const NAMED_TWO_DIGIT_DATE =
	/^(?:\d{1,2}[-\s]+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[-\s,]+\d{2}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2},?\s+\d{2})$/i;

function hasDigit(text: string): boolean {
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c >= 48 && c <= 57) return true;
	}
	return false;
}

/** Whether a text cell looks like a date written with a two-digit year (e.g. `1/15/26`, `15-Jan-26`). */
function isTwoDigitTextYear(text: string): boolean {
	if (text.length > 40 || !hasDigit(text)) return false;
	const trimmed = text.trim();
	if (!trimmed) return false;
	const numMatch = NUMERIC_TWO_DIGIT_DATE.exec(trimmed);
	if (numMatch) {
		const a = Number(numMatch[1]);
		const b = Number(numMatch[3]);
		return a >= 1 && b >= 1 && a <= 31 && b <= 31 && (a <= 12 || b <= 12);
	}
	return NAMED_TWO_DIGIT_DATE.test(trimmed);
}

interface SheetCheckContext {
	readonly workbook: Workbook;
	readonly ws: Worksheet;
	readonly index: number;
	readonly onErrorValue: boolean;
	readonly onCalcCol: boolean;
	readonly onTwoDigitYear: boolean;
	readonly onNumberAsText: boolean;
	readonly onInconsistent: boolean;
	readonly onOmitsAdjacent: boolean;
	readonly onUnlocked: boolean;
	readonly onEmptyRef: boolean;
	readonly onListDv: boolean;
	readonly outliers: Set<number>;
	readonly sigCache: Map<number, string>;
	readonly ignoredByFlag: Map<IgnoredErrorFlag, CellRange[]> | undefined;
	readonly listDvs: readonly DataValidation[];
	readonly listItemsCache: Map<DataValidation, ListItem[] | undefined>;
}

function buildSheetCheckContext(
	workbook: Workbook,
	ws: Worksheet,
	index: number,
	on: ReadonlySet<ErrorRule>,
	scope?: CellRange,
): SheetCheckContext {
	let ignoredByFlag: Map<IgnoredErrorFlag, CellRange[]> | undefined;
	if (ws.ignoredErrors?.length) {
		ignoredByFlag = new Map();
		for (const entry of ws.ignoredErrors) {
			for (const flag of entry.flags) {
				let ranges = ignoredByFlag.get(flag);
				if (!ranges) ignoredByFlag.set(flag, (ranges = []));
				for (const r of entry.ranges) ranges.push(r);
			}
		}
	}
	const onListDv = on.has('list-data-validation');
	const listDvs = onListDv
		? ws.dataValidations.filter(
				(dv) =>
					dv.type === 'list' &&
					dv.formula1 !== undefined &&
					(!scope || dv.ranges.some((r) => rangesIntersect(r, scope))),
			)
		: [];
	const onCalcCol = on.has('calculated-column');
	return {
		workbook,
		ws,
		index,
		onErrorValue: on.has('error-value'),
		onCalcCol,
		onTwoDigitYear: on.has('two-digit-text-year'),
		onNumberAsText: on.has('number-as-text'),
		onInconsistent: on.has('inconsistent-formula'),
		onOmitsAdjacent: on.has('omits-adjacent-cells'),
		onUnlocked: on.has('unlocked-formula'),
		onEmptyRef: on.has('empty-cell-reference'),
		onListDv: onListDv && listDvs.length > 0,
		outliers: onCalcCol ? calculatedColumnOutliers(workbook, index, scope) : new Set(),
		sigCache: new Map(),
		ignoredByFlag,
		listDvs,
		listItemsCache: new Map(),
	};
}

function failsListValidationCached(
	ctx: SheetCheckContext,
	row: number,
	col: number,
	value: CellValue,
): boolean {
	if (value === null || value === '') return false;
	const dvs = ctx.listDvs;
	let dv: DataValidation | undefined;
	outer: for (let i = 0; i < dvs.length; i++) {
		const rule = dvs[i]!;
		for (let j = 0; j < rule.ranges.length; j++) {
			const r = rule.ranges[j]!;
			if (row >= r.start.row && row <= r.end.row && col >= r.start.col && col <= r.end.col) {
				dv = rule;
				break outer;
			}
		}
	}
	if (!dv || dv.formula1 === undefined) return false;
	let items: ListItem[] | undefined;
	if (ctx.listItemsCache.has(dv)) {
		items = ctx.listItemsCache.get(dv);
	} else {
		items = listSource(ctx.workbook, ctx.index, dv.formula1, undefined, {
			sheet: ctx.index,
			row,
			col,
		});
		ctx.listItemsCache.set(dv, items);
	}
	if (!items) return false;
	for (let i = 0; i < items.length; i++) if (listItemMatches(items[i]!, value)) return false;
	return true;
}

function isIgnoredFast(ctx: SheetCheckContext, rule: ErrorRule, row: number, col: number): boolean {
	if (!ctx.ignoredByFlag) return false;
	const ranges = ctx.ignoredByFlag.get(RULE_FLAG[rule]);
	if (!ranges) return false;
	for (let i = 0; i < ranges.length; i++) {
		const r = ranges[i]!;
		if (row >= r.start.row && row <= r.end.row && col >= r.start.col && col <= r.end.col)
			return true;
	}
	return false;
}

function checkCell(
	ctx: SheetCheckContext,
	cell: Cell,
	row: number,
	col: number,
	out: ErrorIssue[],
): void {
	const push = (rule: ErrorRule, code?: string): void => {
		if (isIgnoredFast(ctx, rule, row, col)) return;
		const issue: ErrorIssue = { sheet: ctx.index, row, col, rule };
		if (code !== undefined) issue.code = code;
		out.push(issue);
	};
	if (ctx.outliers.size > 0 && ctx.outliers.has(cellKey(row, col))) push('calculated-column');
	if (cell.formula) {
		const at = { sheet: ctx.index, row, col };
		if (ctx.onEmptyRef && readsEmptyCell(ctx.workbook, at, cell.formula))
			push('empty-cell-reference');
		if (ctx.onErrorValue && isCellError(cell.value)) push('error-value', cell.value.error);
		if (ctx.onInconsistent && inconsistent(ctx.ws.rows, row, col, cell.formula, ctx.sigCache))
			push('inconsistent-formula');
		if (ctx.onOmitsAdjacent && omitsAdjacent(ctx.workbook, at, cell.formula))
			push('omits-adjacent-cells');
		if (ctx.onUnlocked && styleAt(ctx.workbook, cell.styleId).protection?.locked === false)
			push('unlocked-formula');
	} else if (typeof cell.value === 'string' && cell.value.length > 0) {
		if (ctx.onNumberAsText && hasDigit(cell.value) && parseNumberText(cell.value) !== undefined)
			push('number-as-text');
		else if (ctx.onTwoDigitYear && isTwoDigitTextYear(cell.value)) push('two-digit-text-year');
	}
	if (ctx.onListDv && failsListValidationCached(ctx, row, col, cell.value))
		push('list-data-validation');
}

function keysAscending(map: ReadonlyMap<number, unknown>): boolean {
	let prev = -Infinity;
	for (const k of map.keys()) {
		if (k <= prev) return false;
		prev = k;
	}
	return true;
}

/**
 * Every issue on a sheet inside `range`, in reading order, minus ignored errors.
 * Designed for viewport-scoped error checking without scanning the whole sheet.
 */
export function findErrorsInRange(
	workbook: Workbook,
	sheet: number,
	range: CellRange,
	rules: readonly ErrorRule[] = DEFAULT_ERROR_RULES,
): ErrorIssue[] {
	const ws = workbook.sheets[sheet];
	if (!ws || !rules.length) return [];
	const norm = normalizeRange(range);
	const ctx = buildSheetCheckContext(workbook, ws, sheet, new Set(rules), norm);
	const out: ErrorIssue[] = [];
	forEachCellInRange(ws, norm, (cell, row, col) => checkCell(ctx, cell, row, col, out));
	return out;
}

/**
 * Every issue on a sheet (all sheets when `sheet` is undefined), in reading order, minus the
 * ones the sheet's `ignoredErrors` switch off.
 */
export function findErrors(
	workbook: Workbook,
	sheet?: number,
	rules: readonly ErrorRule[] = DEFAULT_ERROR_RULES,
): ErrorIssue[] {
	if (!rules.length) return [];
	const on = new Set(rules);
	const out: ErrorIssue[] = [];
	for (let index = 0; index < workbook.sheets.length; index++) {
		if (sheet !== undefined && sheet !== index) continue;
		const ws = workbook.sheets[index]!;
		const ctx = buildSheetCheckContext(workbook, ws, index, on);
		const rowIter = keysAscending(ws.rows)
			? ws.rows.keys()
			: Array.from(ws.rows.keys()).sort((a, b) => a - b);
		for (const row of rowIter) {
			const cells = ws.rows.get(row);
			if (!cells || !cells.size) continue;
			if (keysAscending(cells)) {
				for (const [col, cell] of cells) checkCell(ctx, cell, row, col, out);
			} else {
				const cols = Array.from(cells.keys()).sort((a, b) => a - b);
				for (let i = 0; i < cols.length; i++) {
					const col = cols[i]!;
					const cell = cells.get(col);
					if (cell) checkCell(ctx, cell, row, col, out);
				}
			}
		}
	}
	return out;
}

/** The first issue after (or, going back, before) a cell, wrapping around; undefined when none. */
export function adjacentIssue(
	issues: readonly ErrorIssue[],
	from: CellRef,
	direction: 1 | -1,
	includeCurrent = false,
): ErrorIssue | undefined {
	if (!issues.length) return undefined;
	const order = (i: CellRef): number[] => [i.sheet, i.row, i.col];
	const cmp = (a: CellRef, b: CellRef): number => {
		const x = order(a);
		const y = order(b);
		for (let k = 0; k < 3; k++) if (x[k] !== y[k]) return (x[k] ?? 0) - (y[k] ?? 0);
		return 0;
	};
	const ahead = (i: ErrorIssue): boolean =>
		direction === 1
			? includeCurrent
				? cmp(i, from) >= 0
				: cmp(i, from) > 0
			: includeCurrent
				? cmp(i, from) <= 0
				: cmp(i, from) < 0;
	const candidates = issues.filter(ahead);
	if (candidates.length) return direction === 1 ? candidates[0] : candidates[candidates.length - 1];
	return direction === 1 ? issues[0] : issues[issues.length - 1];
}
