/**
 * OOXML DrawingML guide formula evaluator — core types and evaluation.
 *
 * Implements the formula system defined in ISO/IEC 29500-1 §20.1.9.11 (fmla)
 * for `a:gd` guide definitions used in preset and custom geometries.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * A single guide definition parsed from an `a:gd` XML element.
 *
 * Guides are named variables whose values are computed by evaluating
 * a formula expression against the current variable context.
 */
export interface GeometryGuide {
	/** Guide variable name (e.g. `"adj"`, `"g0"`, `"x1"`). */
	name: string;
	// Raw formula string, e.g. "*/ w adj 100000"
	formula: string;
}

/** Shape dimensions used as built-in variables for formula evaluation. */
export interface GeometryContext {
	/** Shape width in EMU. */
	w: number;
	/** Shape height in EMU. */
	h: number;
}

/**
 * Internal representation of a parsed formula: an operator token
 * followed by zero or more operand tokens (either numeric literals
 * or variable references).
 */
interface ParsedFormula {
	// The operator mnemonic (e.g. "*/", "+-", "sin", "val").
	op: string;
	/** Operand tokens — numeric literal strings or variable names. */
	args: string[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/**
 * OOXML angle unit scale factor.
 *
 * OOXML represents angles in 60,000ths of a degree (e.g. 5400000 = 90 degrees).
 */
export const ANGLE_SCALE = 60000;

/**
 * Convert an OOXML angle value (in 60,000ths of a degree) to radians.
 *
 * @param ooxmlAngle - Angle in OOXML units (60,000ths of a degree).
 * @returns The equivalent angle in radians.
 */
export function angleToRadians(ooxmlAngle: number): number {
	// ooxmlAngle / 60000 => degrees, then * (PI / 180) => radians
	return (ooxmlAngle / ANGLE_SCALE) * (Math.PI / 180);
}

// ---------------------------------------------------------------------------
// Formula parser
// ---------------------------------------------------------------------------

/**
 * Parse a raw formula string into its operator and argument tokens.
 *
 * Formula strings are whitespace-separated tokens where the first token
 * is the operator and the rest are operands. For example:
 * `"*\/ w adj 100000"` parses to `{ op: "*\/", args: ["w", "adj", "100000"] }`.
 *
 * @param fmla - The raw formula string from the `@_fmla` XML attribute.
 * @returns The parsed formula with operator and argument tokens.
 */
export function parseFormula(fmla: string): ParsedFormula {
	const parts = fmla.trim().split(/\s+/);
	const op = parts[0] ?? '';
	const args = parts.slice(1);
	return { op, args };
}

// ---------------------------------------------------------------------------
// Resolve a single operand (may be a number literal or a variable name)
// ---------------------------------------------------------------------------

/**
 * Resolve a single operand token to a numeric value.
 *
 * The token is first tested as a numeric literal. If that fails,
 * it is looked up as a variable name in the provided context.
 * Unknown variables resolve to 0 defensively.
 *
 * @param token - A numeric literal string or variable name.
 * @param variables - The current variable context.
 * @returns The resolved numeric value.
 */
/**
 * Pre-compiled formula where each operand is already classified as either a numeric
 * literal or a variable name, avoiding repeated regex splits and `Number()` calls.
 */
export interface CompiledFormula {
	readonly op: string;
	readonly a0: number | string;
	readonly a1: number | string;
	readonly a2: number | string;
	readonly fallbackNum: number;
}

export interface CompiledGuide {
	readonly name: string;
	readonly formula: CompiledFormula;
}

const isNumericStart = (code: number): boolean =>
	(code >= 48 && code <= 57) || code === 45 || code === 43 || code === 46;

function compileOperand(token: string | undefined): number | string {
	if (!token) return 0;
	if (isNumericStart(token.charCodeAt(0))) {
		const num = Number(token);
		if (Number.isFinite(num)) return num;
	}
	return token;
}

/** Compile a raw formula string once into an allocation-free evaluable form. */
export function compileFormula(fmla: string): CompiledFormula {
	const parsed = parseFormula(fmla);
	const fallbackNum = Number(parsed.op) || 0;
	return {
		op: parsed.op,
		a0: compileOperand(parsed.args[0]),
		a1: compileOperand(parsed.args[1]),
		a2: compileOperand(parsed.args[2]),
		fallbackNum,
	};
}

const resolveCompiled = (operand: number | string, vars: Map<string, number>): number =>
	typeof operand === 'number' ? operand : (vars.get(operand) ?? 0);

/** Evaluate a pre-compiled formula against `vars` with zero allocations. */
export function evaluateCompiledFormula(
	compiled: CompiledFormula,
	vars: Map<string, number>,
): number {
	switch (compiled.op) {
		case 'val':
			return resolveCompiled(compiled.a0, vars);
		case 'abs':
			return Math.abs(resolveCompiled(compiled.a0, vars));
		case 'sqrt':
			return Math.sqrt(Math.max(resolveCompiled(compiled.a0, vars), 0));
		case '+-':
			return (
				resolveCompiled(compiled.a0, vars) +
				resolveCompiled(compiled.a1, vars) -
				resolveCompiled(compiled.a2, vars)
			);
		case '*/': {
			const z = resolveCompiled(compiled.a2, vars);
			if (z === 0) return 0;
			return (resolveCompiled(compiled.a0, vars) * resolveCompiled(compiled.a1, vars)) / z;
		}
		case '+/': {
			const z = resolveCompiled(compiled.a2, vars);
			if (z === 0) return 0;
			return (resolveCompiled(compiled.a0, vars) + resolveCompiled(compiled.a1, vars)) / z;
		}
		case '?:':
		case 'if':
			return resolveCompiled(compiled.a0, vars) > 0
				? resolveCompiled(compiled.a1, vars)
				: resolveCompiled(compiled.a2, vars);
		case 'min':
			return Math.min(resolveCompiled(compiled.a0, vars), resolveCompiled(compiled.a1, vars));
		case 'max':
			return Math.max(resolveCompiled(compiled.a0, vars), resolveCompiled(compiled.a1, vars));
		case 'mod': {
			const a = resolveCompiled(compiled.a0, vars);
			const b = resolveCompiled(compiled.a1, vars);
			const c = resolveCompiled(compiled.a2, vars);
			return Math.sqrt(a * a + b * b + c * c);
		}
		case 'pin': {
			const lo = resolveCompiled(compiled.a0, vars);
			const val = resolveCompiled(compiled.a1, vars);
			const hi = resolveCompiled(compiled.a2, vars);
			return Math.max(lo, Math.min(val, hi));
		}
		case 'sin': {
			const sinVal = Math.sin(angleToRadians(resolveCompiled(compiled.a1, vars)));
			if (!Number.isFinite(sinVal)) return 0;
			return resolveCompiled(compiled.a0, vars) * sinVal;
		}
		case 'cos': {
			const cosVal = Math.cos(angleToRadians(resolveCompiled(compiled.a1, vars)));
			if (!Number.isFinite(cosVal)) return 0;
			return resolveCompiled(compiled.a0, vars) * cosVal;
		}
		case 'tan': {
			const tanVal = Math.tan(angleToRadians(resolveCompiled(compiled.a1, vars)));
			if (!Number.isFinite(tanVal)) return 0;
			return resolveCompiled(compiled.a0, vars) * tanVal;
		}
		case 'atan': {
			const radians = Math.atan(resolveCompiled(compiled.a0, vars));
			return (radians * 180 * ANGLE_SCALE) / Math.PI;
		}
		case 'at2':
		case 'atan2': {
			const radians = Math.atan2(
				resolveCompiled(compiled.a1, vars),
				resolveCompiled(compiled.a0, vars),
			);
			return (radians * 180 * ANGLE_SCALE) / Math.PI;
		}
		case 'cat2': {
			const angle = Math.atan2(
				resolveCompiled(compiled.a2, vars),
				resolveCompiled(compiled.a1, vars),
			);
			return resolveCompiled(compiled.a0, vars) * Math.cos(angle);
		}
		case 'sat2': {
			const angle = Math.atan2(
				resolveCompiled(compiled.a2, vars),
				resolveCompiled(compiled.a1, vars),
			);
			return resolveCompiled(compiled.a0, vars) * Math.sin(angle);
		}
		default:
			return compiled.fallbackNum;
	}
}

export function resolveOperand(token: string, variables: Map<string, number>): number {
	// Numeric literal fast check
	if (token.length > 0 && isNumericStart(token.charCodeAt(0))) {
		const num = Number(token);
		if (Number.isFinite(num)) {
			return num;
		}
	}

	// Variable lookup (case-sensitive per spec)
	const value = variables.get(token);
	if (value !== undefined) {
		return value;
	}

	// Fallback for whitespace-padded numeric literals
	if (token.length > 0) {
		const num = Number(token);
		if (Number.isFinite(num)) {
			return num;
		}
	}

	// Unknown variable - treat as 0 (defensive)
	return 0;
}

// ---------------------------------------------------------------------------
// Evaluate a single formula
// ---------------------------------------------------------------------------

/**
 * Evaluate a single parsed formula against the current variable context.
 *
 * Implements all OOXML DrawingML formula operators as defined in
 * ISO/IEC 29500-1 section 20.1.9.11, including arithmetic (`+-`, `*\/`, `+/`),
 * trigonometric (`sin`, `cos`, `tan`, `atan`, `at2`), conditional (`?:`),
 * clamping (`pin`), modulus (`mod`), and combined trig functions (`cat2`, `sat2`).
 *
 * @param parsed - The parsed formula (operator + argument tokens).
 * @param vars - The current variable context (guide names mapped to values).
 * @returns The computed numeric result.
 */
export function evaluateFormula(parsed: ParsedFormula, vars: Map<string, number>): number {
	/** Shorthand: resolve the operand at position `idx`, defaulting to "0". */
	const r = (idx: number): number => resolveOperand(parsed.args[idx] ?? '0', vars);

	switch (parsed.op) {
		// val x — literal value
		case 'val':
			return r(0);

		// abs x — absolute value
		case 'abs':
			return Math.abs(r(0));

		// sqrt x — square root
		case 'sqrt':
			return Math.sqrt(Math.max(r(0), 0));

		// +- x y z — x + y - z
		case '+-':
			return r(0) + r(1) - r(2);

		// */ x y z — (x * y) / z
		case '*/': {
			const z = r(2);
			if (z === 0) {
				return 0;
			}
			return (r(0) * r(1)) / z;
		}

		// +/ x y z — (x + y) / z
		case '+/': {
			const z = r(2);
			if (z === 0) {
				return 0;
			}
			return (r(0) + r(1)) / z;
		}

		// ?: x y z — if x > 0 then y else z
		case '?:':
		case 'if':
			return r(0) > 0 ? r(1) : r(2);

		// min x y — minimum
		case 'min':
			return Math.min(r(0), r(1));

		// max x y — maximum
		case 'max':
			return Math.max(r(0), r(1));

		// mod x y z — sqrt(x² + y² + z²)
		case 'mod': {
			const a = r(0);
			const b = r(1);
			const c = r(2);
			return Math.sqrt(a * a + b * b + c * c);
		}

		// pin x y z — clamp y between x and z
		case 'pin': {
			const lo = r(0);
			const val = r(1);
			const hi = r(2);
			return Math.max(lo, Math.min(val, hi));
		}

		// sin x y — x * sin(y) where y is in OOXML angle units
		case 'sin': {
			const sinVal = Math.sin(angleToRadians(r(1)));
			if (!Number.isFinite(sinVal)) {
				return 0;
			}
			return r(0) * sinVal;
		}

		// cos x y — x * cos(y) where y is in OOXML angle units
		case 'cos': {
			const cosVal = Math.cos(angleToRadians(r(1)));
			if (!Number.isFinite(cosVal)) {
				return 0;
			}
			return r(0) * cosVal;
		}

		// tan x y — x * tan(y) where y is in OOXML angle units
		case 'tan': {
			const angle = angleToRadians(r(1));
			const tanVal = Math.tan(angle);
			if (!Number.isFinite(tanVal)) {
				return 0;
			}
			return r(0) * tanVal;
		}

		// atan x — atan(x) result in OOXML angle units
		// x is a ratio scaled by the shape coordinate space
		case 'atan': {
			const radians = Math.atan(r(0));
			// Convert radians back to OOXML angle units: rad * (180/PI) * 60000
			return (radians * 180 * ANGLE_SCALE) / Math.PI;
		}

		// at2 x y -> arctan(y / x), i.e. Math.atan2(y, x), result in OOXML angle
		// units. ECMA-376 / ISO-IEC-29500-1 section 20.1.9.6 defines the operand
		// order as (x, y) with the ARGUMENTS REVERSED relative to Math.atan2, so
		// the first operand is the horizontal component and the second is the
		// vertical one. This matches the companion `cat2`/`sat2` operators below,
		// which take (x, y, z) and compute atan2(z, y).
		case 'at2':
		case 'atan2': {
			const radians = Math.atan2(r(1), r(0));
			// Convert radians back to OOXML angle units
			return (radians * 180 * ANGLE_SCALE) / Math.PI;
		}

		// cat2 x y z — x * cos(atan2(z, y))
		// Computes the cosine-component of a vector scaled by x
		case 'cat2': {
			const angle = Math.atan2(r(2), r(1));
			return r(0) * Math.cos(angle);
		}

		// sat2 x y z — x * sin(atan2(z, y))
		// Computes the sine-component of a vector scaled by x
		case 'sat2': {
			const angle = Math.atan2(r(2), r(1));
			return r(0) * Math.sin(angle);
		}

		default:
			// Unknown formula — try to interpret as a numeric literal
			return Number(parsed.op) || 0;
	}
}
