import { normalizeFunctionName } from '../formula/ast';
import { safeTokens } from '../formula/ref-text';
import type { Workbook } from '../model';

const cube = /^CUBE(?:KPIMEMBER|MEMBER|MEMBERPROPERTY|RANKEDMEMBER|SET|VALUE)$/;

/** The first argument names a workbook connection. A cell, defined name or
 * expression can resolve to any connection, so keep it until it can be resolved.
 * Tokenizing avoids treating a label containing CUBEVALUE as a reference. */
export function usesCubeConnection(workbook: Workbook, name: string): boolean {
	const key = name.toLowerCase();
	const uses = (formula?: string) => {
		if (!formula || !/CUBE(?:KPIMEMBER|MEMBER|RANKEDMEMBER|SET|VALUE)/i.test(formula)) return false;
		const tokens = safeTokens(formula)?.filter((token) => token.kind !== 'ws');
		if (!tokens) return true;
		return tokens.some((token, i) => {
			if (token.kind !== 'func' || !cube.test(normalizeFunctionName(token.text))) return false;
			const first = tokens[i + 2];
			const end = tokens[i + 3]?.kind;
			return (
				tokens[i + 1]?.kind !== 'open' ||
				first?.kind !== 'string' ||
				(end !== 'comma' && end !== 'close' && end !== 'semicolon') ||
				String(first.value).toLowerCase() === key
			);
		});
	};
	for (const defined of workbook.definedNames) if (uses(defined.formula)) return true;
	for (const sheet of workbook.sheets) {
		for (const row of sheet.rows.values())
			for (const cell of row.values()) if (uses(cell.formula)) return true;
		for (const table of sheet.tables)
			if (
				table.columns.some(
					(column) => uses(column.calculatedColumnFormula) || uses(column.totalsRowFormula),
				)
			)
				return true;
		for (const validation of sheet.dataValidations)
			if (uses(validation.formula1) || uses(validation.formula2)) return true;
		for (const format of sheet.conditionalFormats)
			for (const rule of format.rules) {
				if (rule.type === 'cellIs' && rule.formulas.some(uses)) return true;
				if (rule.type === 'expression' && uses(rule.formula)) return true;
				const thresholds =
					rule.type === 'dataBar'
						? [rule.min, rule.max]
						: rule.type === 'colorScale' || rule.type === 'iconSet'
							? rule.thresholds
							: [];
				if (thresholds.some((t) => t.type === 'formula' && uses(t.value))) return true;
			}
	}
	return false;
}
