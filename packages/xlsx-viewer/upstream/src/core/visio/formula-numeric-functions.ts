import { formulaFailure } from './formula';
import type { VisioFormulaValue } from './formula';
import { finiteFormulaValue } from './formula-arithmetic';

export const numericFormulaFunctions = new Set([
	'AND',
	'OR',
	'NOT',
	'BITAND',
	'BITNOT',
	'BITOR',
	'BITXOR',
	'MOD',
	'_MOD',
	'MODULUS',
	'CEILING',
	'FLOOR',
]);
function scalarBitMask(input: VisioFormulaValue, name: string): number {
	const value = finiteFormulaValue(input);
	if (value.unit !== 'scalar') return formulaFailure('unit', `${name} requires a scalar bitmask`);
	// ShapeSheet truncates toward zero and uses the low 16 bits of the signed operand.
	const bits = Math.trunc(value.value);
	if (bits < -0x80000000 || bits > 0x7fffffff)
		return formulaFailure('value', `${name} requires a signed 32-bit input after truncation`);
	return bits & 0xffff;
}

/** Numeric-only subset of Microsoft ShapeSheet logical, bitmask and remainder functions.
 * https://learn.microsoft.com/en-us/office/client-developer/visio/modulus-function
 * https://learn.microsoft.com/en-us/office/client-developer/visio/bitxor-function
 */
export function evaluateNumericFormulaFunction(
	name: string,
	args: readonly VisioFormulaValue[],
): VisioFormulaValue {
	const arity = (min: number, max = min) => {
		if (args.length < min || args.length > max)
			return formulaFailure('arity', `Invalid ${name} argument count`);
	};
	const scalar = (value: number): VisioFormulaValue => ({ value, unit: 'scalar' });
	if (name === 'CEILING' || name === 'FLOOR') {
		// CEILING rounds away from zero and FLOOR towards it, to a multiple (1 when omitted).
		// https://learn.microsoft.com/en-us/office/client-developer/visio/ceiling-function
		arity(1, 2);
		const value = finiteFormulaValue(args[0]!);
		const explicitStep = args[1];
		if (value.unit === 'scalar' && (!explicitStep || explicitStep.unit === 'scalar')) {
			const step = explicitStep ? finiteFormulaValue(explicitStep).value : Math.sign(value.value);
			const epsilon = 1e-9;
			if (Math.abs(value.value) <= epsilon || Math.abs(step) <= epsilon) return scalar(0);
			if (Math.sign(step) !== Math.sign(value.value))
				return formulaFailure(
					'value',
					`${name} requires the number and multiple to have the same sign`,
				);
			const quotient = value.value / step;
			// Native CEILING admits a near-integer quotient; FLOOR truncates without snapping.
			const count = name === 'CEILING' ? Math.ceil(quotient - epsilon) : Math.floor(quotient);
			return finiteFormulaValue(scalar(count === 0 ? 0 : count * step));
		}
		const step = args[1] ? finiteFormulaValue(args[1]) : { value: 1, unit: 'scalar' as const };
		if (step.unit !== 'scalar' && step.unit !== value.unit && value.unit !== 'scalar')
			return formulaFailure('unit', `Invalid ${name} multiple`);
		if (value.value === 0) return value;
		if (step.value === 0 || Math.sign(step.value) !== Math.sign(value.value))
			return formulaFailure('value', `Invalid ${name} multiple`);
		// A quotient a rounding error away from a whole number is that whole number.
		const quotient = value.value / step.value;
		const whole = Math.round(quotient);
		const count =
			Math.abs(quotient - whole) < 1e-9
				? whole
				: name === 'CEILING'
					? Math.ceil(quotient)
					: Math.floor(quotient);
		return finiteFormulaValue({
			value: count * step.value,
			unit: value.unit === 'scalar' ? step.unit : value.unit,
		});
	}
	if (name === 'AND' || name === 'OR' || name === 'NOT') {
		arity(1, name === 'NOT' ? 1 : 1024);
		// Microsoft defines any nonzero numeric expression as true, irrespective of its dimension.
		const values = args.map((arg) => finiteFormulaValue(arg).value !== 0);
		return scalar(
			Number(
				name === 'AND' ? values.every(Boolean) : name === 'OR' ? values.some(Boolean) : !values[0],
			),
		);
	}
	if (name === 'BITNOT') {
		arity(1);
		return scalar(~scalarBitMask(args[0]!, name) & 0xffff);
	}
	if (['BITAND', 'BITOR', 'BITXOR'].includes(name)) {
		arity(2);
		const left = scalarBitMask(args[0]!, name);
		const right = scalarBitMask(args[1]!, name);
		return scalar(
			name === 'BITAND' ? left & right : name === 'BITOR' ? left | right : left ^ right,
		);
	}
	if (name === 'MOD' || name === '_MOD' || name === 'MODULUS') {
		arity(2);
		const dividend = finiteFormulaValue(args[0]!),
			divisor = finiteFormulaValue(args[1]!);
		if (divisor.value === 0) return formulaFailure('value', `${name} division by zero`);
		// Visio computes both functions in internal units and keeps the dividend's unit.
		// Legacy MOD ignores the dividend's sign; MODULUS uses both signs for the quotient.
		const legacy = name !== 'MODULUS';
		const numerator = legacy ? Math.abs(dividend.value) : dividend.value;
		const denominator = legacy ? Math.abs(divisor.value) : divisor.value;
		const remainder = numerator - Math.floor(numerator / denominator) * denominator;
		const value = legacy && divisor.value < 0 ? -remainder : remainder;
		return finiteFormulaValue({ value: value === 0 ? 0 : value, unit: dividend.unit });
	}
	return formulaFailure('unsupported', `Unsupported numeric function ${name}`);
}
