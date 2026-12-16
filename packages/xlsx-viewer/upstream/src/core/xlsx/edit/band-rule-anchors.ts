// Conditional formats and validations whose ranges a band shift (Insert cells, Delete cells) moves
// unevenly. Relative formulas are written against the top-left of the rule's bounding box, so the
// formula of each range has to be rewritten as the formula of that range's own cells (Excel's
// model, measured in `__fixtures__/excel-structural-shifts.json`): per range, as the cells move,
// then written against the new bounding box. One rule stays when every range gives the same
// formula; otherwise it splits into one rule per formula, each with its own ranges.
import {
	type CellAddress,
	type CellRange,
	boundingStart,
	rangeContains,
	rangesIntersect,
} from '../address';
import type { ConditionalFormat, DataValidation, Worksheet } from '../model';
import { shiftFormulaInBand } from './band-formulas';
import { crossesBand, deletedCells } from './band-guards';
import { joinRuleAreas, ruleAreas, type RuleArea } from './band-rule-ranges';
import { rewriteConditionalRule } from './conditional-formulas';
import { tokenize } from './deps';
import { type AxisShift, sameRange, shiftRangeInBand, subtractRange } from './range-math';
import type { Band } from './shift-sheet';
import { moveValidationFormula } from './validation-ranges';

/** The rule copies a band shift reads its original formulas from, by the live rule. */
export interface PristineRules {
	formats: Map<ConditionalFormat, ConditionalFormat>;
	validations: Map<DataValidation, DataValidation>;
}

/** Whether a rule on these ranges is rebased per range (several ranges, or one the band cuts). */
export function needsPerRange(ranges: CellRange[], shift: AxisShift, band: Band): boolean {
	return ranges.length > 1 || ranges.some(crossesBand(shift, band));
}

/** Copies the rules `needsPerRange` covers, before the workbook-wide formula rewrite changes them. */
export function capturePristine(sheet: Worksheet, shift: AxisShift, band: Band): PristineRules {
	const copy = <T extends { ranges: CellRange[] }>(rules: T[]): Map<T, T> =>
		new Map(
			rules.filter((r) => needsPerRange(r.ranges, shift, band)).map((r) => [r, structuredClone(r)]),
		);
	return { formats: copy(sheet.conditionalFormats), validations: copy(sheet.dataValidations) };
}

/** How a kind of rule exposes its formulas. */
interface RuleKind<T> {
	validation: boolean;
	rewrite(rule: T, fn: (formula: string) => string): void;
}

const formatKind: RuleKind<ConditionalFormat> = {
	validation: false,
	rewrite: (format, fn) => {
		for (const rule of format.rules) rewriteConditionalRule(rule, fn);
	},
};

const validationKind: RuleKind<DataValidation> = {
	validation: true,
	rewrite: (rule, fn) => {
		for (const key of ['formula1', 'formula2'] as const)
			if (rule[key] !== undefined) rule[key] = fn(rule[key]);
	},
};

/** A selection can have its active corner in a hole between its areas.
 * When that corner is both the relative target and the deleted cell,
 * Excel applies the target to the first selected cell. Separate just
 * the cells losing their targets before rebasing the surviving pieces. */
function deletedCorner<T extends { ranges: CellRange[] }>(
	rule: T,
	kind: RuleKind<T>,
	anchor: CellAddress,
	removed: CellRange | undefined,
): { origin: CellAddress; ranges: CellRange[] } | undefined {
	const first = rule.ranges[0]?.start;
	if (
		!removed ||
		!first ||
		!rangeContains(removed, anchor) ||
		rule.ranges.some((r) => rangeContains(r, anchor)) ||
		rangeContains(removed, first)
	)
		return undefined;
	let referenced = false;
	kind.rewrite(structuredClone(rule), (formula) => {
		try {
			referenced ||= tokenize(formula).some(
				({ ref, prefix }) =>
					!prefix &&
					ref?.kind === 'cell' &&
					!ref.start.rowAbs &&
					!ref.start.colAbs &&
					ref.start.row === anchor.row &&
					ref.start.col === anchor.col,
			);
		} catch {
			// Unparsed formulas retain the ordinary range anchor.
		}
		return formula;
	});
	if (!referenced) return undefined;
	const project = (cell: CellAddress) => ({
		row: cell.row + first.row - anchor.row,
		col: cell.col + first.col - anchor.col,
	});
	const cut = { start: project(removed.start), end: project(removed.end) };
	const ranges = rule.ranges.flatMap((r) => {
		if (!rangesIntersect(r, cut)) return [r];
		const hit = {
			start: {
				row: Math.max(r.start.row, cut.start.row),
				col: Math.max(r.start.col, cut.start.col),
			},
			end: { row: Math.min(r.end.row, cut.end.row), col: Math.min(r.end.col, cut.end.col) },
		};
		return [...subtractRange(r, cut), hit];
	});
	return { origin: first, ranges };
}

function splitRule<T extends { ranges: CellRange[] }>(
	rule: T,
	kind: RuleKind<T>,
	sheet: string,
	shift: AxisShift,
	band: Band,
): T[] {
	const anchor = boundingStart(rule.ranges);
	if (!anchor) return [rule];
	const removed = shift.count < 0 ? deletedCells(shift, band) : undefined;
	const corner = deletedCorner(rule, kind, anchor, removed);
	const origin = corner?.origin ?? anchor;
	const groups = new Map<
		string,
		{ areas: RuleArea[]; proto: T; at: CellAddress; moved: boolean }
	>();
	for (const area of ruleAreas(corner?.ranges ?? rule.ranges, shift, band)) {
		const { source: range, pieces } = area;
		// The cell the formula is taken to live in: the range's first cell the shift leaves.
		const survivors = removed ? subtractRange(range, removed) : [range];
		// The bounding box can start inside the deleted rectangle. Use a real
		// surviving cell for the rewrite, then rebase to the group's box below.
		const from =
			survivors.reduce<CellAddress | undefined>(
				(first, { start }) =>
					!first || start.row < first.row || (start.row === first.row && start.col < first.col)
						? start
						: first,
				undefined,
			) ?? range.start;
		const to = shiftRangeInBand({ start: from, end: from }, shift, band.lo, band.hi)?.start ?? from;
		const proto = structuredClone({ ...rule, ranges: [] });
		const seen: string[] = [];
		kind.rewrite(proto, (formula) => {
			const moved = moveValidationFormula(formula, from.row - origin.row, from.col - origin.col);
			const next = shiftFormulaInBand(moved, sheet, sheet, shift, band);
			seen.push(moveValidationFormula(next, -to.row, -to.col));
			return next;
		});
		const key = JSON.stringify(seen);
		const group = groups.get(key);
		const moved = pieces.length !== 1 || !sameRange(pieces[0]!, range);
		if (group) {
			group.areas.push(area);
			group.moved ||= moved;
		} else groups.set(key, { areas: [area], proto, at: to, moved });
	}
	// Rules whose ranges the shift moved follow the ones it left where they were.
	const sorted = Array.from(groups.values());
	if (!corner) sorted.sort((a, b) => Number(a.moved) - Number(b.moved));
	else if (kind.validation) sorted.reverse();
	return sorted.map(({ areas, proto, at }) => {
		const ranges = joinRuleAreas(areas, shift, kind.validation);
		const start = boundingStart(ranges) ?? at;
		kind.rewrite(proto, (f) => moveValidationFormula(f, start.row - at.row, start.col - at.col));
		return Object.assign(proto, { ranges });
	});
}

/** The rules a conditional format becomes when a band shift moves its ranges unevenly. */
export function splitFormatInBand(
	format: ConditionalFormat,
	sheet: string,
	shift: AxisShift,
	band: Band,
): ConditionalFormat[] {
	return splitRule(format, formatKind, sheet, shift, band);
}

/** The rules a validation becomes when a band shift moves its ranges unevenly. */
export function splitValidationInBand(
	rule: DataValidation,
	sheet: string,
	shift: AxisShift,
	band: Band,
): DataValidation[] {
	return splitRule(rule, validationKind, sheet, shift, band);
}

/**
 * Excel numbers the rules a split makes one after another and moves the rules below them down:
 * the copies get the source's priorities offset by their position, and the returned bump says
 * which priorities above `above` the other rules must move by.
 */
export function numberSplitPriorities(
	copies: ConditionalFormat[],
): { above: number; by: number } | undefined {
	if (copies.length < 2) return undefined;
	const priorities = copies[0]!.rules.map((r) => r.priority);
	const above = Math.max(...priorities);
	const span = above - Math.min(...priorities) + 1;
	copies.forEach((format, g) => {
		for (const rule of format.rules) rule.priority += g * span;
	});
	return { above, by: (copies.length - 1) * span };
}
