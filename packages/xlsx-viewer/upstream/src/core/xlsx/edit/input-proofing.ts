import { correctEditedText, type TextReplacementOptions } from '../../text/autocorrect';
import { isFormulaText } from '../formula/editor-text';
import { parseCellInput } from '../numfmt/input';
import type { FormatOptions } from '../numfmt/types';

/** Proofing applies to plain text cell entries. The entry parser owns all other value types. */
export function isProofableCellInput(text: string, format?: FormatOptions): boolean {
	return (
		!isFormulaText(text) && !text.startsWith('{=') && parseCellInput(text, format).value === text
	);
}

/** Correct changed plain-text tokens before validation and committing the cell edit. */
export function correctCellInput(
	text: string,
	previous: string,
	proofing: TextReplacementOptions,
	format?: FormatOptions,
): string {
	if (
		(!proofing.commonTypos && !proofing.symbols) ||
		text === previous ||
		!isProofableCellInput(text, format)
	)
		return text;
	return correctEditedText(text, previous, proofing);
}
