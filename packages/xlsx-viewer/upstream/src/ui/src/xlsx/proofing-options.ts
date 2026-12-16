import type { TextReplacementOptions } from 'ooxml-core/text';
import { isProofableCellInput } from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';

export interface ExcelProofingOptions extends TextReplacementOptions {
	spellCheck: boolean;
}

export const EXCEL_PROOFING_DEFAULTS: Readonly<ExcelProofingOptions> = {
	spellCheck: false,
	commonTypos: false,
	symbols: false,
};

const settings = new WeakMap<EditorContext, Readonly<ExcelProofingOptions>>();

export function excelProofing(ctx: EditorContext): Readonly<ExcelProofingOptions> {
	return settings.get(ctx) ?? EXCEL_PROOFING_DEFAULTS;
}

export function setExcelProofing(ctx: EditorContext, proofing: ExcelProofingOptions): void {
	settings.set(ctx, proofing);
	ctx.requestRender();
}

/** Keep native spelling out of formulas and numeric inputs, including in the formula bar. */
export function updateCellSpellcheck(
	input: HTMLInputElement | HTMLTextAreaElement,
	ctx: EditorContext,
	editing: boolean,
): void {
	const check =
		editing &&
		excelProofing(ctx).spellCheck &&
		(input.value === '' || isProofableCellInput(input.value));
	const value = String(check);
	if (input.getAttribute('spellcheck') !== value) input.setAttribute('spellcheck', value);
}
