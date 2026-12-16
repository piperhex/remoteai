/**
 * OOXML DrawingML guide formula evaluator — public API.
 *
 * Built-in variable seeding, guide evaluation, adjustment parsing,
 * and coordinate resolution.
 */

import type { CompiledGuide, GeometryContext, GeometryGuide } from './guide-formula-eval';
import {
	ANGLE_SCALE,
	compileFormula,
	evaluateCompiledFormula,
	evaluateFormula,
	parseFormula,
	resolveOperand,
} from './guide-formula-eval';
import { at } from './indexed';

// ---------------------------------------------------------------------------
// Built-in variables
// ---------------------------------------------------------------------------

const WD_DIVISORS: readonly (readonly [string, number])[] = [
	['wd2', 2],
	['wd3', 3],
	['wd4', 4],
	['wd5', 5],
	['wd6', 6],
	['wd8', 8],
	['wd10', 10],
	['wd12', 12],
	['wd16', 16],
	['wd32', 32],
];

const HD_DIVISORS: readonly (readonly [string, number])[] = [
	['hd2', 2],
	['hd3', 3],
	['hd4', 4],
	['hd5', 5],
	['hd6', 6],
	['hd8', 8],
	['hd10', 10],
	['hd12', 12],
	['hd16', 16],
	['hd32', 32],
];

const SSD_DIVISORS: readonly (readonly [string, number])[] = [
	['ssd2', 2],
	['ssd4', 4],
	['ssd6', 6],
	['ssd8', 8],
	['ssd16', 16],
	['ssd32', 32],
];

const CD2 = 180 * ANGLE_SCALE;
const CD4 = 90 * ANGLE_SCALE;
const CD8 = 45 * ANGLE_SCALE;
const THREE_CD4 = 270 * ANGLE_SCALE;
const THREE_CD8 = 135 * ANGLE_SCALE;
const FIVE_CD8 = 225 * ANGLE_SCALE;
const SEVEN_CD8 = 315 * ANGLE_SCALE;

/**
 * Seed the built-in variables for a shape of the given dimensions.
 *
 * Built-in variables are defined by the OOXML spec (ISO/IEC 29500-1 section 20.1.9):
 * - **Position/size:** `w`, `h`, `l`, `t`, `r`, `b`, `hc` (horizontal center), `vc` (vertical center)
 * - **Width fractions:** `wd2` through `wd32` (width divided by the standard divisors)
 * - **Height fractions:** `hd2` through `hd32` (height divided by the standard divisors)
 * - **Short/long side:** `ss`, `ls`, `ssd2` through `ssd32`
 * - **Angular constants:** `cd2` (180 degrees), `cd4` (90 degrees), `cd8` (45 degrees), etc.
 *
 * All angular values are in OOXML angle units (60,000ths of a degree).
 *
 * @param ctx - Shape dimensions (width and height).
 * @returns A Map of built-in variable names to their computed values.
 */
export function createBuiltinVariables(ctx: GeometryContext): Map<string, number> {
	const { w, h } = ctx;
	const vars = new Map<string, number>();

	// Position & size
	vars.set('w', w);
	vars.set('h', h);
	vars.set('l', 0);
	vars.set('t', 0);
	vars.set('r', w);
	vars.set('b', h);
	vars.set('hc', w / 2);
	vars.set('vc', h / 2);

	// Width divided by N
	for (let i = 0; i < WD_DIVISORS.length; i++) {
		const entry = WD_DIVISORS[i]!;
		vars.set(entry[0], w / entry[1]);
	}

	// Height divided by N
	for (let i = 0; i < HD_DIVISORS.length; i++) {
		const entry = HD_DIVISORS[i]!;
		vars.set(entry[0], h / entry[1]);
	}

	// Short side / long side
	const ss = Math.min(w, h);
	const ls = Math.max(w, h);
	vars.set('ss', ss);
	vars.set('ls', ls);

	// Short side divided by N
	for (let i = 0; i < SSD_DIVISORS.length; i++) {
		const entry = SSD_DIVISORS[i]!;
		vars.set(entry[0], ss / entry[1]);
	}

	// Angular constants in OOXML units (60,000ths of a degree)
	vars.set('cd2', CD2);
	vars.set('cd4', CD4);
	vars.set('cd8', CD8);
	vars.set('3cd4', THREE_CD4);
	vars.set('3cd8', THREE_CD8);
	vars.set('5cd8', FIVE_CD8);
	vars.set('7cd8', SEVEN_CD8);

	return vars;
}

/** Compile a list of guide definitions once for repeated evaluation. */
export function compileGuides(guides: readonly GeometryGuide[]): CompiledGuide[] {
	const out: CompiledGuide[] = new Array(guides.length);
	for (let i = 0; i < guides.length; i++) {
		const g = guides[i]!;
		out[i] = { name: g.name, formula: compileFormula(g.formula) };
	}
	return out;
}

/** Evaluate pre-compiled guides directly, seeding `defaults` then `overrides` without an extra Map. */
export function evaluateCompiledGuides(
	guides: readonly CompiledGuide[],
	ctx: GeometryContext,
	defaults?: Readonly<Record<string, number>>,
	overrides?: Readonly<Record<string, number>>,
): Map<string, number> {
	const vars = createBuiltinVariables(ctx);
	if (defaults) {
		for (const name in defaults) {
			const value = defaults[name];
			if (value !== undefined) vars.set(name, value);
		}
	}
	if (overrides) {
		for (const name in overrides) {
			const value = overrides[name];
			if (value !== undefined && Number.isFinite(value)) vars.set(name, value);
		}
	}
	for (let i = 0; i < guides.length; i++) {
		const guide = guides[i]!;
		const value = evaluateCompiledFormula(guide.formula, vars);
		vars.set(guide.name, Number.isFinite(value) ? value : 0);
	}
	return vars;
}

// ---------------------------------------------------------------------------
// Evaluate guides
// ---------------------------------------------------------------------------

/**
 * Evaluate a list of geometry guides in order, resolving each guide's
 * formula against the accumulated variable context.
 *
 * @param guides - Ordered list of guide definitions from `a:gdLst` or `a:avLst`.
 * @param ctx - Shape dimensions for built-in variables.
 * @param adjustments - Optional adjustment values (from `a:avLst`), pre-seeded.
 * @returns A Map of all resolved variable names → numeric values.
 */
export function evaluateGuides(
	guides: GeometryGuide[],
	ctx: GeometryContext,
	adjustments?: Map<string, number>,
): Map<string, number> {
	const vars = createBuiltinVariables(ctx);

	// Seed adjustment values first (they may be referenced by guide formulas)
	if (adjustments) {
		for (const [name, value] of adjustments) {
			vars.set(name, value);
		}
	}

	// Evaluate guides in order (each may reference previously-defined guides)
	for (const guide of guides) {
		const parsed = parseFormula(guide.formula);
		const value = evaluateFormula(parsed, vars);
		vars.set(guide.name, Number.isFinite(value) ? value : 0);
	}

	return vars;
}

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

/**
 * Parse `a:gd` XML elements into GeometryGuide array.
 *
 * @param gdNodes - Array of guide definition XML objects with `@_name` and `@_fmla` attributes.
 * @returns Ordered list of parsed guide definitions.
 */
export function parseGuideDefinitions(
	gdNodes: ReadonlyArray<Record<string, unknown>>,
): GeometryGuide[] {
	const guides: GeometryGuide[] = [];
	for (const gd of gdNodes) {
		const name = String(gd?.['@_name'] ?? '').trim();
		const fmla = String(gd?.['@_fmla'] ?? '').trim();
		if (name && fmla) {
			guides.push({ name, formula: fmla });
		}
	}
	return guides;
}

/**
 * Parse adjustment values from `a:avLst/a:gd` into a Map.
 *
 * Each adjustment guide has a formula typically of the form `val <number>`.
 * This extracts the adjustment name and its numeric value.
 */
export function parseAdjustmentValues(
	gdNodes: ReadonlyArray<Record<string, unknown>>,
): Map<string, number> {
	const adjustments = new Map<string, number>();
	for (const gd of gdNodes) {
		const name = String(gd?.['@_name'] ?? '').trim();
		if (!name) {
			continue;
		}

		// Try @_val attribute first
		const valAttr = gd?.['@_val'];
		if (valAttr !== undefined) {
			const parsed = Number.parseInt(String(valAttr), 10);
			if (Number.isFinite(parsed)) {
				adjustments.set(name, parsed);
				continue;
			}
		}

		// Fall back to formula parsing
		const fmla = String(gd?.['@_fmla'] ?? '').trim();
		if (fmla) {
			const valMatch = fmla.match(/^val\s+(-?\d+)$/i);
			if (valMatch) {
				const parsed = Number.parseInt(at(valMatch, 1), 10);
				if (Number.isFinite(parsed)) {
					adjustments.set(name, parsed);
				}
			}
		}
	}
	return adjustments;
}

// ---------------------------------------------------------------------------
// Coordinate resolution
// ---------------------------------------------------------------------------

/**
 * Resolve a coordinate value that may be a guide name or a numeric literal.
 *
 * In OOXML geometry paths, coordinates like `x` and `y` in `a:pt` can be
 * either numeric literals or references to guide variable names.
 */
export function resolveCoordinate(
	value: string | number | undefined,
	variables: Map<string, number>,
): number {
	if (value === undefined) {
		return 0;
	}
	if (typeof value === 'number') {
		return value;
	}

	const trimmed = String(value).trim();
	// Try numeric parse first
	const num = Number(trimmed);
	if (Number.isFinite(num)) {
		return num;
	}

	// Variable lookup
	return resolveOperand(trimmed, variables);
}
