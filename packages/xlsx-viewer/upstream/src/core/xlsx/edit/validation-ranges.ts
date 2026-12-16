import { boundingStart, type CellAddress, type CellRange } from '../address';
import type { DataValidation } from '../model';
import { compileRuleTemplate } from '../formula/transform';
import { subtractRange } from './range-math';

/** Validation formulas are relative to the top-left of their ranges' bounding box. */
export function validationAnchor(ranges: CellRange[]): CellAddress {
	return boundingStart(ranges) ?? { row: Infinity, col: Infinity };
}

export function moveValidationFormula(formula: string, dRow: number, dCol: number): string {
	if (!dRow && !dCol) return formula;
	const equals = formula.startsWith('=');
	const moved = compileRuleTemplate(equals ? formula.slice(1) : formula).translate(dRow, dCol);
	return equals ? `=${moved}` : moved;
}

/** Replaces ranges while retaining each surviving cell's relative validation semantics. */
export function rebaseValidation(rule: DataValidation, ranges: CellRange[]): DataValidation {
	const old = validationAnchor(rule.ranges);
	const next = validationAnchor(ranges);
	const result = { ...structuredClone(rule), ranges };
	for (const key of ['formula1', 'formula2'] as const)
		if (result[key] !== undefined)
			result[key] = moveValidationFormula(result[key], next.row - old.row, next.col - old.col);
	return result;
}

/** Removes an area from validation rules, adjusting formulas when their origin changes. */
export function removeValidationArea(rules: DataValidation[], area: CellRange): DataValidation[] {
	return rules.flatMap((rule) => {
		const ranges = rule.ranges.flatMap((r) => subtractRange(r, area));
		return ranges.length ? [rebaseValidation(rule, ranges)] : [];
	});
}
