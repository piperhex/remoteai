import type { DefinedName } from './model';
import type { RefSpec, SheetPrefix } from './formula/ast';
import { safeTokens } from './formula/ref-text';

/** A local name shadows the global one. Never use an ambiguous name as an edit target. */
export function uniqueDefinedName(
	names: readonly DefinedName[],
	sheet: number,
	name: string,
): DefinedName | undefined {
	const key = name.toLowerCase();
	const relevant = names.filter((entry) => entry.name.toLowerCase() === key);
	const local = relevant.filter((entry) => entry.localSheet === sheet);
	const matches = local.length ? local : relevant.filter((entry) => entry.localSheet === undefined);
	return matches.length === 1 ? matches[0] : undefined;
}

/** Only a fixed single-sheet range is independent of the calculation context.
 * Callers must also check whether the workbook qualifier belongs to their source. */
export function fixedTarget(formula: string): { prefix: SheetPrefix; ref: RefSpec } | undefined {
	if (formula.length > 8192) return;
	const tokens = safeTokens(formula.trim().replace(/^=/, ''));
	const token = tokens?.length === 1 && tokens[0];
	if (
		!token ||
		token.kind !== 'ref' ||
		!token.ref ||
		token.spill ||
		!token.prefix?.sheet ||
		token.prefix.sheet2 !== undefined
	)
		return;
	const { start, end, kind } = token.ref;
	if (kind !== 'rows' && !(start.colAbs && end.colAbs)) return;
	if (kind !== 'cols' && !(start.rowAbs && end.rowAbs)) return;
	return { prefix: token.prefix, ref: token.ref };
}
