// The text Review > Spelling walks: the worksheet's text constants in row-major order, split into
// words by the shared tokenizer (`text/spelling-tokens`).
import type { CellAddress } from '../address';
import type { Worksheet } from '../model';
import { spellingTokens, type SpellingToken } from '../../text/spelling-tokens';

export interface SpellingTarget {
	at: CellAddress;
	text: string;
	tokens: SpellingToken[];
}

/**
 * The text constants of `sheet` from `from` (row-major), at most `maxCells` of them. Formula
 * results are not text the user typed, so formulas are skipped; cells with rich text are counted
 * in `skipped`.
 */
export function spellingTargets(
	sheet: Worksheet,
	options: { from?: CellAddress; maxCells?: number } = {},
): { targets: SpellingTarget[]; skipped: number } {
	const { from, maxCells = 20_000 } = options;
	const targets: SpellingTarget[] = [];
	let skipped = 0;
	for (const row of [...sheet.rows.keys()].sort((a, b) => a - b)) {
		if (from && row < from.row) continue;
		const cells = sheet.rows.get(row);
		if (!cells) continue;
		for (const col of [...cells.keys()].sort((a, b) => a - b)) {
			if (from && row === from.row && col < from.col) continue;
			const cell = cells.get(col);
			if (!cell || cell.formula !== undefined || typeof cell.value !== 'string') continue;
			const tokens = spellingTokens(cell.value);
			if (!tokens.length) continue;
			// Mixed formatting would be lost by a change, so such cells are counted, not walked.
			if (cell.richText?.length) {
				skipped++;
				continue;
			}
			targets.push({ at: { row, col }, text: cell.value, tokens });
			if (targets.length >= maxCells) return { targets, skipped };
		}
	}
	return { targets, skipped };
}
