import { formulaFailure } from './formula';
import type { VisioFormulaValue } from './formula';
import {
	compatibleFormulaUnits,
	finiteFormulaValue,
	formulaExponentUnit,
} from './formula-arithmetic';

/**
 * Rounding, power, logarithm and inverse trigonometric functions of the ShapeSheet, the ones
 * shape formulas use most after arithmetic and IF (`ROUND(Width*0.5,2)`, `POW(Width,2)`,
 * `ATAN(Height/Width)`). Units follow the argument: rounding keeps the unit of the value, the
 * transcendental functions take and return scalars, the inverse trigonometric ones return angles.
 * https://learn.microsoft.com/en-us/office/client-developer/visio/round-function-visioshapesheet
 */
export const mathFormulaFunctions: ReadonlySet<string> = new Set([
	'ROUND',
	'INT',
	'INTUP',
	'TRUNC',
	'POW',
	'MAGNITUDE',
	'EXP',
	'LN',
	'LOG10',
	'ASIN',
	'ACOS',
	'ATAN',
	'SINH',
	'COSH',
	'TANH',
	'DEG',
	'RAD',
	'ANG360',
	'SUM',
]);

/** A quotient a rounding error away from a whole number is that whole number. */
function snap(value: number): number {
	const whole = Math.round(value);
	return Math.abs(value - whole) < 1e-9 * Math.max(1, Math.abs(value)) ? whole : value;
}

const scalar = (value: number): VisioFormulaValue => finiteFormulaValue({ value, unit: 'scalar' });

export function evaluateMathFormulaFunction(
	name: string,
	args: readonly VisioFormulaValue[],
): VisioFormulaValue {
	const arity = (min: number, max = min) => {
		if (args.length < min || args.length > max)
			return formulaFailure('arity', `Invalid ${name} argument count`);
	};
	const first = args[0];
	if (!first) return formulaFailure('arity', `Invalid ${name} argument count`);
	const value = finiteFormulaValue(first);
	if (name === 'ROUND') {
		arity(1, 2);
		const digits = args[1] ? finiteFormulaValue(args[1]) : { value: 0, unit: 'scalar' as const };
		const places = value.unit === 'scalar' ? Math.trunc(digits.value) : digits.value;
		if (digits.unit !== 'scalar' || !Number.isInteger(places) || Math.abs(places) > 15)
			return formulaFailure('value', 'ROUND requires a supported number of digits from -15 to 15');
		const factor = 10 ** places;
		// For a scalar, Visio rounds the actual scaled value; 1.005 * 100 falls below 100.5.
		let scaled = Math.abs(value.value) * factor;
		if (value.unit !== 'scalar') {
			const nearest = Math.round(scaled * 2) / 2;
			if (Math.abs(scaled - nearest) < 1e-9 * Math.max(1, scaled)) scaled = nearest;
		}
		return finiteFormulaValue({
			value: (Math.sign(value.value) * Math.round(scaled)) / factor,
			unit: value.unit,
		});
	}
	if (name === 'INTUP') {
		arity(1);
		// Visio rounds in the argument's display unit; the evaluator stores only its dimension.
		if (value.unit !== 'scalar') return formulaFailure('unit', 'INTUP requires a scalar');
		return scalar(Math.ceil(value.value - 1e-9) + 0);
	}
	if (name === 'TRUNC' && args.length === 2) {
		const digits = finiteFormulaValue(args[1]!);
		if (value.unit !== 'scalar' || digits.unit !== 'scalar')
			return formulaFailure('unit', 'Two-argument TRUNC requires scalar arguments');
		const places = Math.trunc(digits.value);
		// Visio leaves the value unchanged below -8 places. At very large positive
		// precision, overflowing the scale also leaves no fractional digits to remove.
		if (places < -8 || places > 308) return value;
		if (places < 0) {
			const factor = 10 ** -places;
			return scalar(Math.trunc(value.value / factor) * factor);
		}
		const factor = 10 ** places;
		const scaled = value.value * factor;
		// Unlike ROUND, Visio does not snap a product just below an integer (0.29 * 100).
		return Number.isFinite(scaled) ? scalar(Math.trunc(scaled) / factor) : value;
	}
	if (name === 'INT' || name === 'TRUNC') {
		arity(1);
		const whole = snap(value.value);
		return finiteFormulaValue({
			value: name === 'INT' ? Math.floor(whole) : Math.trunc(whole),
			unit: value.unit,
		});
	}
	if (name === 'MAGNITUDE') {
		arity(4);
		const rise = args[1]!;
		const runWeight = args[2]!;
		const run = args[3]!;
		if (
			value.unit !== 'scalar' ||
			runWeight.unit !== 'scalar' ||
			(rise.unit !== 'scalar' && rise.unit !== 'length') ||
			(run.unit !== 'scalar' && run.unit !== 'length')
		)
			return formulaFailure(
				'unsupported',
				'MAGNITUDE requires scalar weights and lengths or numbers',
			);
		// Visio promotes a bare coordinate to internal inches when the other is a length.
		return finiteFormulaValue({
			value: Math.sqrt((value.value * rise.value) ** 2 + (runWeight.value * run.value) ** 2),
			unit: rise.unit === 'length' || run.unit === 'length' ? 'length' : 'scalar',
		});
	}
	if (name === 'SUM') {
		// Adds its arguments, which must share a dimension (`SUM(1 in,2 in)` is 3 in).
		let total = value;
		for (const item of args.slice(1)) {
			const next = finiteFormulaValue(item);
			total = finiteFormulaValue({
				value: total.value + next.value,
				unit: compatibleFormulaUnits(total, next),
			});
		}
		return total;
	}
	if (name === 'DEG' || name === 'RAD' || name === 'ANG360') {
		arity(1);
		if (value.unit !== 'scalar' && value.unit !== 'angle')
			return formulaFailure('unit', `${name} requires an angle or a number`);
		// Angles are radians inside the sheet. DEG only labels its argument as an angle (Visio
		// shows DEG(90) as 5156.6 deg, since 90 is taken as radians); RAD reads a plain number
		// as degrees and converts it, and leaves an angle alone.
		if (name === 'DEG') return { value: value.value, unit: 'angle' };
		if (name === 'RAD')
			return finiteFormulaValue({
				value: value.unit === 'scalar' ? (value.value * Math.PI) / 180 : value.value,
				unit: 'angle',
			});
		const turn = 2 * Math.PI;
		let angle = value.value % turn;
		if (angle < 0) angle += turn;
		// A rounding error short of a full turn is the start of the turn.
		if (Math.abs(angle - turn) < 1e-12) angle = 0;
		return { value: angle + 0, unit: 'angle' };
	}
	if (name === 'POW') {
		arity(2);
		const exponent = finiteFormulaValue(args[1]!);
		const result = value.value ** exponent.value;
		return finiteFormulaValue({ value: result, unit: formulaExponentUnit(value.unit, exponent) });
	}
	arity(1);
	if (name === 'SINH' || name === 'COSH' || name === 'TANH') {
		if (value.unit !== 'scalar' && value.unit !== 'angle')
			return formulaFailure('unit', `${name} requires an angle or a number`);
		// Visio treats bare numbers as radians; explicit angles already use internal radians.
		const radians = value.value;
		return scalar(
			name === 'SINH'
				? Math.sinh(radians)
				: name === 'COSH'
					? Math.cosh(radians)
					: Math.tanh(radians),
		);
	}
	if (value.unit !== 'scalar') return formulaFailure('unit', `${name} requires a scalar`);
	if (name === 'EXP') return scalar(Math.exp(value.value));
	if (name === 'LN' || name === 'LOG10') {
		if (!(value.value > 0)) return formulaFailure('value', `${name} requires a positive number`);
		return scalar(name === 'LN' ? Math.log(value.value) : Math.log10(value.value));
	}
	if (name === 'ATAN') return finiteFormulaValue({ value: Math.atan(value.value), unit: 'angle' });
	if (name === 'ASIN' || name === 'ACOS') {
		if (Math.abs(value.value) > 1)
			return formulaFailure('value', `${name} requires a number from -1 to 1`);
		return finiteFormulaValue({
			value: name === 'ASIN' ? Math.asin(value.value) : Math.acos(value.value),
			unit: 'angle',
		});
	}
	return formulaFailure('unsupported', `Unsupported function ${name}`);
}
