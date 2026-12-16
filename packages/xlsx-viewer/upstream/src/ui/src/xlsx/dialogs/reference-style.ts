// The reference style (A1 or R1C1, File > Options > Formulas) in the formula and range fields of
// dialogs: a stored A1 formula is shown in R1C1 relative to the cell it is anchored to, and what
// is typed is read back to A1 from that cell, as the formula bar does.
import {
	type CellAddress,
	type CellRange,
	formatRange,
	formulaFromR1C1,
	formulaToR1C1,
} from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';

/** Whether the workbook shows references in R1C1. */
export function usesR1C1(ctx: EditorContext): boolean {
	return ctx.workbook()?.refMode === 'R1C1';
}

/** A stored A1 formula (no `=`) as a field shows it, with its `=`. */
export function formulaShown(ctx: EditorContext, formula: string, base: CellAddress): string {
	return `=${usesR1C1(ctx) ? formulaToR1C1(formula, base) : formula}`;
}

/** What a field holds as a stored A1 formula, without its leading `=`. */
export function formulaTyped(ctx: EditorContext, text: string, base: CellAddress): string {
	const formula = text.trim().replace(/^=/, '');
	return usesR1C1(ctx) ? formulaFromR1C1(formula, base) : formula;
}

/** The cell R1C1 references typed in a range field are read from; undefined in A1. */
export function r1c1Base(ctx: EditorContext): CellAddress | undefined {
	return usesR1C1(ctx) ? ctx.selection.get().active : undefined;
}

/** A range as a range field shows it: `A1:D5` in A1, absolute `R1C1:R5C4` in R1C1. */
export function rangeShown(ctx: EditorContext, range: CellRange): string {
	const text = formatRange(range);
	return usesR1C1(ctx) ? referenceShown(ctx, text.replace(/([A-Z]+)(\d+)/g, '$$$1$$$2')) : text;
}

/** An absolute A1 reference (`$A$1:$C$9`, `$1:$2`) as a range field shows it. */
export function referenceShown(ctx: EditorContext, reference: string): string {
	return usesR1C1(ctx) && reference
		? formulaToR1C1(reference, ctx.selection.get().active)
		: reference;
}

/** A typed range reference in A1, R1C1 references read from the active cell. */
export function referenceTyped(ctx: EditorContext, text: string): string {
	const value = text.trim().replace(/^=/, '');
	return usesR1C1(ctx) && value ? formulaFromR1C1(value, ctx.selection.get().active) : value;
}

/** `A1:B2` as `$A$1:$B$2`, leaving a sheet prefix alone. */
function absolute(reference: string): string {
	const bang = reference.lastIndexOf('!');
	const cells = reference.slice(bang + 1).replace(/\$?([A-Z]+)\$?(\d+)/g, '$$$1$$$2');
	return reference.slice(0, bang + 1) + cells;
}

/** A list of A1 references (`A1:B2,C3`) as a field shows it: absolute R1C1 in R1C1. */
export function referenceListShown(
	ctx: EditorContext,
	references: readonly string[],
	separator: string,
): string {
	return references
		.map((reference) => (usesR1C1(ctx) ? referenceShown(ctx, absolute(reference)) : reference))
		.join(separator);
}

/** A typed list of references back in A1 (as typed in A1), joined with `separator`. */
export function referenceListTyped(ctx: EditorContext, text: string, separator: string): string {
	if (!usesR1C1(ctx)) return text;
	return text
		.trim()
		.replace(/^=/, '')
		.split(/[\s,;]+/)
		.filter(Boolean)
		.map((reference) => referenceTyped(ctx, reference))
		.join(separator);
}

/** The top left cell of `ranges`, which a rule's relative references are measured from. */
export function rangesAnchor(ranges: readonly CellRange[]): CellAddress {
	let row = Infinity;
	let col = Infinity;
	for (const range of ranges) {
		row = Math.min(row, range.start.row, range.end.row);
		col = Math.min(col, range.start.col, range.end.col);
	}
	return Number.isFinite(row) ? { row, col } : { row: 0, col: 0 };
}
