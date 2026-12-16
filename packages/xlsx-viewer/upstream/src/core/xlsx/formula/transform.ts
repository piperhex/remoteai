// Token-level formula rewriting: everything except the touched references keeps the user's text.
import { type CellRange, MAX_COL, MAX_ROW, columnLabel, normalizeRange } from '../address';
import type { RefCorner, RefSpec } from './ast';
import { rewriteRef, safeTokens, sameSpec } from './ref-text';
import { joinTokens } from './tokenizer';
import type { readReference } from './lexemes';

export { formatRefSpec, prefixText, safeTokens } from './ref-text';
export { renameSheetInFormula, type ShiftSpec, shiftFormula } from './shift-formula';

type TemplateRef = {
	readonly kind: RefSpec['kind'];
	readonly start: RefCorner;
	readonly end: RefCorner;
	readonly prefix: string;
	readonly spill: boolean;
	readonly raw: string;
};

type TemplatePart = string | TemplateRef;

/** A pre-tokenized formula whose relative references can be shifted without re-tokenizing. */
export interface FormulaTemplate {
	translate(dRow: number, dCol: number): string;
}

const hasRelativePart = (spec: RefSpec): boolean => {
	if (spec.kind === 'cols') return !spec.start.colAbs || !spec.end.colAbs;
	if (spec.kind === 'rows') return !spec.start.rowAbs || !spec.end.rowAbs;
	return !spec.start.rowAbs || !spec.start.colAbs || !spec.end.rowAbs || !spec.end.colAbs;
};

function offset(index: number, delta: number, max: number, wrap: boolean): number {
	const moved = index + delta;
	// The dimensions of the Excel grid are powers of two. A rule stores
	// relative offsets modulo that grid, including offsets above row one.
	return wrap ? moved & max : moved;
}

function formatShiftedRef(part: TemplateRef, dRow: number, dCol: number, wrap: boolean): string {
	const { kind, start, end } = part;
	const sRow = kind === 'cols' || start.rowAbs ? start.row : offset(start.row, dRow, MAX_ROW, wrap);
	const sCol = kind === 'rows' || start.colAbs ? start.col : offset(start.col, dCol, MAX_COL, wrap);
	if (sRow < 0 || sRow > MAX_ROW || sCol < 0 || sCol > MAX_COL) return `${part.prefix}#REF!`;
	if (kind === 'cell') {
		if (sRow === start.row && sCol === start.col) return part.raw;
		return `${part.prefix}${start.colAbs ? '$' : ''}${columnLabel(sCol)}${start.rowAbs ? '$' : ''}${sRow + 1}${part.spill ? '#' : ''}`;
	}
	const eRow = kind === 'cols' || end.rowAbs ? end.row : offset(end.row, dRow, MAX_ROW, wrap);
	const eCol = kind === 'rows' || end.colAbs ? end.col : offset(end.col, dCol, MAX_COL, wrap);
	if (eRow < 0 || eRow > MAX_ROW || eCol < 0 || eCol > MAX_COL) return `${part.prefix}#REF!`;
	if (sRow === start.row && sCol === start.col && eRow === end.row && eCol === end.col)
		return part.raw;
	if (kind === 'cols')
		return `${part.prefix}${start.colAbs ? '$' : ''}${columnLabel(sCol)}:${end.colAbs ? '$' : ''}${columnLabel(eCol)}${part.spill ? '#' : ''}`;
	if (kind === 'rows')
		return `${part.prefix}${start.rowAbs ? '$' : ''}${sRow + 1}:${end.rowAbs ? '$' : ''}${eRow + 1}${part.spill ? '#' : ''}`;
	return `${part.prefix}${start.colAbs ? '$' : ''}${columnLabel(sCol)}${start.rowAbs ? '$' : ''}${sRow + 1}:${end.colAbs ? '$' : ''}${columnLabel(eCol)}${end.rowAbs ? '$' : ''}${eRow + 1}${part.spill ? '#' : ''}`;
}

/**
 * Compiles a formula once so repeated translations (shared formulas, conditional-format ranges)
 * shift integer coordinates directly without re-tokenizing on every cell.
 */
export function compileFormulaTemplate(formula: string): FormulaTemplate {
	return compileTemplate(formula, false);
}

/** Conditional formats and validation rules use grid-relative references. */
export function compileRuleTemplate(formula: string): FormulaTemplate {
	return compileTemplate(formula, true);
}

function compileTemplate(formula: string, wrap: boolean): FormulaTemplate {
	const tokens = safeTokens(formula);
	if (!tokens) return { translate: () => formula };
	const parts: TemplatePart[] = [];
	let literal = '';
	let hasDynamic = false;
	for (const token of tokens) {
		if (token.kind === 'ref' && token.ref && hasRelativePart(token.ref)) {
			if (literal) {
				parts.push(literal);
				literal = '';
			}
			parts.push({
				kind: token.ref.kind,
				start: token.ref.start,
				end: token.ref.end,
				prefix: token.prefix?.text ?? '',
				spill: !!token.spill,
				raw: token.text,
			});
			hasDynamic = true;
		} else {
			literal += token.text;
		}
	}
	if (!hasDynamic) return { translate: () => formula };
	if (literal) parts.push(literal);
	return {
		translate(dRow: number, dCol: number): string {
			if (dRow === 0 && dCol === 0) return formula;
			let out = '';
			for (let i = 0; i < parts.length; i++) {
				const part = parts[i]!;
				out += typeof part === 'string' ? part : formatShiftedRef(part, dRow, dCol, wrap);
			}
			return out;
		},
	};
}

/** Moves relative references by (dRow, dCol), as copying or filling a formula does. Off-grid parts become #REF!. */
export function translateFormula(formula: string, dRow: number, dCol: number): string {
	if (dRow === 0 && dCol === 0) return formula;
	const tokens = safeTokens(formula);
	if (!tokens) return formula;
	for (const token of tokens) {
		if (token.kind !== 'ref' || !token.ref) continue;
		const spec = token.ref;
		const move = (c: RefCorner): RefCorner | undefined => {
			const row = spec.kind === 'cols' || c.rowAbs ? c.row : c.row + dRow;
			const col = spec.kind === 'rows' || c.colAbs ? c.col : c.col + dCol;
			if (row < 0 || row > MAX_ROW || col < 0 || col > MAX_COL) return undefined;
			return { ...c, row, col };
		};
		const start = move(spec.start);
		const end = move(spec.end);
		const next = start && end ? { kind: spec.kind, start, end } : undefined;
		if (next && sameSpec(next, spec)) continue;
		token.text = rewriteRef(token, next);
	}
	return joinTokens(tokens);
}

/** The ranges a formula references directly (for coloured reference highlighting). */
export function referencedRanges(
	formula: string,
	formulaSheet: string,
): { sheet: string; range: CellRange }[] {
	const tokens = safeTokens(formula);
	if (!tokens) return [];
	const out: { sheet: string; range: CellRange }[] = [];
	for (const token of tokens) {
		if (token.kind !== 'ref' || !token.ref || token.prefix?.book !== undefined) continue;
		const { start, end } = token.ref;
		out.push({
			sheet: token.prefix?.sheet ?? formulaSheet,
			range: normalizeRange({
				start: { row: start.row, col: start.col },
				end: { row: end.row, col: end.col },
			}),
		});
	}
	return out;
}

/** A reference token's position in formula text, for colouring references while editing. */
export interface ReferenceSpan {
	/** Character offsets into the formula exactly as passed (a leading `=` counts). */
	start: number;
	end: number;
	/** The reference text including its sheet prefix (`'My Sheet'!A1:B2`). */
	text: string;
	/** The sheet it points at (`formulaSheet` when unqualified). */
	sheet: string;
	range: CellRange;
}

/**
 * Every A1 reference in a formula with its character span (cells, areas, whole rows and
 * columns, sheet-qualified ones). `#REF!`, 3D and external-workbook references are skipped;
 * an unparsable formula yields no spans.
 */
export function referenceSpans(
	formula: string,
	formulaSheet: string,
	readRef?: typeof readReference,
): ReferenceSpan[] {
	const tokens = safeTokens(formula, readRef);
	if (!tokens) return [];
	const out: ReferenceSpan[] = [];
	for (const token of tokens) {
		if (token.kind !== 'ref' || !token.ref) continue;
		const prefix = token.prefix;
		if (prefix && (prefix.book !== undefined || prefix.sheet2 !== undefined)) continue;
		const { start, end } = token.ref;
		out.push({
			start: token.start,
			end: token.start + token.text.length,
			text: token.text,
			sheet: prefix?.sheet ?? formulaSheet,
			range: normalizeRange({
				start: { row: start.row, col: start.col },
				end: { row: end.row, col: end.col },
			}),
		});
	}
	return out;
}
