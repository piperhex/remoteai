/**
 * Syntax highlighting for the VBA editor's code pane: the language front end's classification
 * of a source window, as plain ranges. It never fails on bad code (bad characters come back as
 * `invalid`); a window past the front end's own limits is left uncoloured.
 */
import { tokenizeForHighlight, type HighlightKind } from 'vba-interpreter/lang';

/** One coloured range: `start` inclusive, `end` exclusive, UTF-16 offsets into the source. */
export interface VbaHighlightRange {
	readonly kind: HighlightKind;
	readonly start: number;
	readonly end: number;
}

/** The highlight ranges of `source`, in source order (none when it is over a limit). */
export function highlightVbaCode(source: string): VbaHighlightRange[] {
	try {
		return tokenizeForHighlight(source).map((token) => ({
			kind: token.kind,
			start: token.span.start.offset,
			end: token.span.end.offset,
		}));
	} catch {
		return [];
	}
}
