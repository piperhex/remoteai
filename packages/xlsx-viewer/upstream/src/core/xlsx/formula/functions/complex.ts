import { rangeSize } from '../../address';
import { toText } from '../coerce';
import type { CallContext } from '../context';
import { ERR, fail, isError, RefValue, type Scalar } from '../values';
import { num, scalar, spec } from './helpers';
import type { FunctionSpec } from './types';

const C = 'Engineering';
type ComplexSuffix = 'i' | 'j' | undefined;

interface Complex {
	re: number;
	im: number;
	suffix: ComplexSuffix;
}

const NUMBER = String.raw`(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?`;
const REAL_ONLY = new RegExp(`^([+-]?${NUMBER})$`);
const IMAGINARY_ONLY = new RegExp(`^([+-]?(?:${NUMBER})?)([ij])$`);
const BOTH = new RegExp(`^([+-]?${NUMBER})([+-])((?:${NUMBER})?)([ij])$`);

const coefficient = (text: string, read: (text: string) => number): number =>
	text === '' || text === '+' ? 1 : text === '-' ? -1 : read(text);

/** A complex number from a number, a blank cell, or text such as `3+4i`, `-j` or `5`. */
export function parseComplex(value: Scalar, read: (text: string) => number = Number): Complex {
	if (isError(value)) fail(value);
	if (typeof value === 'boolean') fail(ERR.VALUE);
	if (value === null || typeof value === 'number')
		return { re: value ?? 0, im: 0, suffix: undefined };
	const text = value;
	const real = REAL_ONLY.exec(text);
	if (real) return { re: read(real[1] ?? ''), im: 0, suffix: undefined };
	const imaginary = IMAGINARY_ONLY.exec(text);
	if (imaginary)
		return {
			re: 0,
			im: coefficient(imaginary[1] ?? '', read),
			suffix: imaginary[2] === 'j' ? 'j' : 'i',
		};
	const both = BOTH.exec(text);
	if (!both) return fail(ERR.NUM);
	const sign = both[2] === '-' ? -1 : 1;
	return {
		re: read(both[1] ?? ''),
		im: sign * coefficient(both[3] ?? '', read),
		suffix: both[4] === 'j' ? 'j' : 'i',
	};
}

/** 15 significant digits, with Excel's `E+05` exponent form. */
function digits(n: number, explicit: boolean): string {
	const precision = n.toPrecision(15);
	const rounded = Number(precision);
	let text = Number.isFinite(n) && !Number.isFinite(rounded) ? precision : rounded.toString();
	if (explicit && rounded !== 0 && Math.abs(rounded) < 1) {
		const [mantissa = '', exponent] = rounded.toExponential().split('e');
		const negative = mantissa.startsWith('-');
		const coefficient = mantissa.slice(negative ? 1 : 0).replace('.', '');
		const zeros = -Number(exponent) - 1;
		// Excel expands fractions whose unsigned decimal form fits in 21 characters.
		if (2 + zeros + coefficient.length <= 21)
			return (negative ? '-' : '') + '0.' + '0'.repeat(zeros) + coefficient;
		text = rounded.toExponential();
	}
	const match = /^(-?[\d.]+)e([+-])(\d+)$/.exec(text);
	return match ? `${match[1]}E${match[2]}${(match[3] ?? '').padStart(2, '0')}` : text;
}

export function formatComplex({ re, im, suffix }: Complex, explicit = false): string {
	const r = !explicit && Math.abs(re) < 1e-15 * Math.max(1, Math.abs(im)) ? 0 : re;
	const i = !explicit && Math.abs(im) < 1e-15 * Math.max(1, Math.abs(re)) ? 0 : im;
	return formatCoefficients(r, i, suffix, explicit);
}

function formatCoefficients(
	r: number,
	i: number,
	suffix = 'i',
	explicit = false,
	print = digits,
): string {
	if (i === 0) return print(r, explicit);
	const imaginary = i === 1 ? suffix : i === -1 ? `-${suffix}` : `${print(i, explicit)}${suffix}`;
	if (r === 0) return imaginary;
	return `${print(r, explicit)}${i > 0 ? '+' : ''}${imaginary}`;
}

const make = (re: number, im: number, suffix: ComplexSuffix): Complex => ({ re, im, suffix });
const modulus = (z: Complex): number => Math.hypot(z.re, z.im);
const argument = (z: Complex): number => Math.atan2(z.im, z.re);
const polar = (r: number, theta: number, s: ComplexSuffix): Complex =>
	make(r * Math.cos(theta), r * Math.sin(theta), s);

const MIN_NORMAL = 2.2250738585072014e-308;

function readExcelCoefficient(text: string): number {
	const [mantissa = '', exponent = '0'] = text.split(/[eE]/);
	const negative = mantissa.startsWith('-');
	const [whole = '', fraction = ''] = mantissa.replace(/^[+-]/, '').split('.');
	const significand = `${whole}${fraction}`.replace(/^0+/, '');
	const shift = Number(exponent);
	if (!significand) return Math.abs(shift) <= 308 ? 0 : fail(ERR.NUM);
	const magnitude = shift + significand.length - fraction.length - 1;
	if (magnitude < -309 || magnitude >= 308) return fail(ERR.NUM);
	// Excel reads at most 15 significant digits of a text coefficient without rounding up.
	const digits = significand.slice(0, 15);
	return Number(`${negative ? '-' : ''}${digits}e${magnitude - digits.length + 1}`);
}

function readNormalCoefficient(text: string): number {
	const value = readExcelCoefficient(text);
	return Math.abs(value) <= MIN_NORMAL ? 0 : value;
}

function divide(a: Complex, b: Complex): Complex {
	const d = b.re * b.re + b.im * b.im;
	if (d === 0) fail(ERR.NUM);
	return make((a.re * b.re + a.im * b.im) / d, (a.im * b.re - a.re * b.im) / d, a.suffix);
}

/** IMDIV preserves small components and rejects values outside Excel's numeric range. */
function divideForExcel(a: Complex, b: Complex): string {
	const suffix = joined(a, b, ERR.NUM);
	const factor = Math.max(Math.abs(b.re), Math.abs(b.im));
	if (factor === 0 || !excelComplexMagnitude(a.re, a.im) || !excelComplexMagnitude(b.re, b.im))
		return fail(ERR.NUM);
	const squared = b.re * b.re + b.im * b.im;
	let result;
	if (squared >= MIN_NORMAL && Number.isFinite(squared)) result = divide(a, b);
	if (!result || !excelComplexMagnitude(result.re, result.im)) {
		// Scale both operands so the divisor's squared norm stays between one and two.
		result = divide(
			make(a.re / factor, a.im / factor, a.suffix),
			make(b.re / factor, b.im / factor, b.suffix),
		);
	}
	if (!excelComplexMagnitude(result.re, result.im)) return fail(ERR.NUM);
	return formatCoefficients(result.re, result.im, suffix);
}

const excelComplexMagnitude = (re: number, im: number): boolean =>
	Math.abs(re) < 1e308 && Math.abs(im) < 1e308;

/** `z^n` by repeated multiplication, which keeps small integer powers exact. */
function integerPower(z: Complex, n: number): Complex {
	let result = one(z);
	for (let i = 0; i < Math.abs(n); i++)
		result = make(
			result.re * z.re - result.im * z.im,
			result.re * z.im + result.im * z.re,
			z.suffix,
		);
	return n < 0 ? divide(one(z), result) : result;
}

function expForExcel(input: Scalar): string {
	const z = parseComplex(input, readExcelCoefficient);
	const radius = Math.exp(z.re);
	// Desktop Excel's out-of-range trig result scales each coefficient by the
	// largest double. A radius rounded to 1 produces #NUM!; at -709 Excel returns zero.
	if (Math.abs(z.im) > 2 ** 27 - 1) {
		if (radius >= 1) return fail(ERR.NUM);
		const scaled = z.re <= -709 ? 0 : radius * Number.MAX_VALUE;
		return formatCoefficients(scaled, scaled, z.suffix, true);
	}
	const { re, im } = polar(radius, z.im, z.suffix);
	if (!excelComplexMagnitude(re, im)) return fail(ERR.NUM);
	// Excel discards subnormal results independently, without dropping normal
	// coefficients just because the other component is much larger.
	return formatCoefficients(
		Math.abs(re) <= MIN_NORMAL ? 0 : re,
		Math.abs(im) <= MIN_NORMAL ? 0 : im,
		z.suffix,
		true,
	);
}
function ln(z: Complex): Complex {
	if (z.re === 0 && z.im === 0) fail(ERR.NUM);
	return make(Math.log(modulus(z)), argument(z), z.suffix);
}
const scale = (z: Complex, k: number): Complex => make(z.re * k, z.im * k, z.suffix);
const sin = (z: Complex): Complex =>
	make(Math.sin(z.re) * Math.cosh(z.im), Math.cos(z.re) * Math.sinh(z.im), z.suffix);
const cos = (z: Complex): Complex =>
	make(Math.cos(z.re) * Math.cosh(z.im), -Math.sin(z.re) * Math.sinh(z.im), z.suffix);
const sinh = (z: Complex): Complex =>
	make(Math.sinh(z.re) * Math.cos(z.im), Math.cosh(z.re) * Math.sin(z.im), z.suffix);
const cosh = (z: Complex): Complex =>
	make(Math.cosh(z.re) * Math.cos(z.im), Math.sinh(z.re) * Math.sin(z.im), z.suffix);
const one = (z: Complex): Complex => make(1, 0, z.suffix);
const reciprocal = (z: Complex): Complex => divide(one(z), z);

/** A real-only input is neutral. An explicit suffix survives zero coefficients and cancellation. */
function joined(a: Complex, b: Complex, mismatch = ERR.VALUE): ComplexSuffix {
	if (a.suffix && b.suffix && a.suffix !== b.suffix) fail(mismatch);
	return a.suffix ?? b.suffix;
}

const unary = (
	name: string,
	description: string,
	fn: (z: Complex) => Complex | number,
): FunctionSpec =>
	spec(name, C, `${name}(inumber)`, description, 1, 1, (args) => {
		const result = fn(parseComplex(scalar(args[0])));
		return typeof result === 'number' ? result : formatComplex(result);
	});

function complexPart(name: string, description: string, part: 're' | 'im'): FunctionSpec {
	return spec(name, C, `${name}(inumber)`, description, 1, 1, (args) => {
		const input = scalar(args[0]);
		const z = parseComplex(input);
		// The text grammar has a stricter range than ordinary worksheet numbers.
		if (typeof input === 'string' && !excelComplexMagnitude(z.re, z.im)) return fail(ERR.NUM);
		return z[part];
	});
}

function addForExcel(a: Complex, b: Complex, operand: Scalar): Complex {
	const suffix = joined(a, b);
	const re = a.re + b.re;
	const im = a.im + b.im;
	if (!Number.isFinite(re) || !Number.isFinite(im)) {
		return fail(typeof operand === 'string' ? ERR.VALUE : ERR.NUM);
	}
	return make(re, im, suffix);
}

function multiplyForExcel(a: Complex, b: Complex): Complex {
	const suffix = joined(a, b);
	const re = a.re * b.re - a.im * b.im;
	const im = a.re * b.im + a.im * b.re;
	if (!Number.isFinite(re) || !Number.isFinite(im)) return fail(ERR.VALUE);
	return make(re, im, suffix);
}

/** Visits blanks in order without allocating or walking each cell of an empty span. */
function productReference(ref: RefValue, ctx: CallContext, visit: (value: Scalar) => void): void {
	for (const { sheet, range } of ref.areas) {
		const { start, end } = range;
		const width = end.col - start.col + 1;
		let next = 0;
		ctx.frame.host.forEachStored(sheet, range, (value, row, col) => {
			const offset = (row - start.row) * width + col - start.col;
			if (offset > next) visit(null);
			visit(value);
			next = offset + 1;
		});
		if (next < rangeSize(range)) visit(null);
	}
}

function formatSum({ re, im, suffix }: Complex): string {
	if (!Number.isFinite(re) || !Number.isFinite(im)) return fail(ERR.NUM);
	// A computed subnormal formats as signed zero, but still occupies its component.
	return formatCoefficients(re, im, suffix, true, (n) =>
		Math.abs(n) <= MIN_NORMAL ? (n < 0 ? '-0' : '0') : digits(n, true),
	);
}

const fold = (
	name: string,
	description: string,
	identity: Complex,
	step: (acc: Complex, next: Complex, operand: Scalar) => Complex,
	{
		read,
		format = formatComplex,
	}: {
		read?: (text: string) => number;
		format?: (value: Complex) => string;
	} = {},
): FunctionSpec =>
	spec(
		name,
		C,
		`${name}(inumber1, [inumber2], ...)`,
		description,
		1,
		255,
		(args, ctx) => {
			let acc: Complex | undefined;
			const visit = (value: Scalar) => {
				const next = parseComplex(value, read);
				acc = acc === undefined ? next : step(acc, next, value);
			};
			for (const arg of args) {
				if (name === 'IMPRODUCT' && arg instanceof RefValue) productReference(arg, ctx, visit);
				else ctx.forEach(arg, visit);
			}
			return format(acc ?? identity);
		},
		['any'],
	);

/** Complex numbers held as text (`COMPLEX` and the `IM` functions). */
export const COMPLEX_FUNCTIONS: FunctionSpec[] = [
	spec(
		'COMPLEX',
		C,
		'COMPLEX(real_num, i_num, [suffix])',
		'Builds a complex number from its real and imaginary coefficients.',
		2,
		3,
		(args) => {
			const suffix = args.length > 2 && args[2] !== null ? toText(scalar(args[2])) : 'i';
			if (suffix !== 'i' && suffix !== 'j') fail(ERR.VALUE);
			return formatComplex(make(num(args[0]), num(args[1]), suffix), true);
		},
	),
	complexPart('IMREAL', 'The real coefficient of a complex number.', 're'),
	complexPart('IMAGINARY', 'The imaginary coefficient of a complex number.', 'im'),
	spec(
		'IMABS',
		C,
		'IMABS(inumber)',
		'The absolute value (modulus) of a complex number.',
		1,
		1,
		(args) =>
			// Excel bounds and normalizes text coefficients before taking the magnitude.
			// Numeric cells (and a finite magnitude) are not subject to that text limit.
			modulus(parseComplex(scalar(args[0]), readNormalCoefficient)),
	),
	spec(
		'IMARGUMENT',
		C,
		'IMARGUMENT(inumber)',
		'The argument theta, an angle in radians.',
		1,
		1,
		(args) => {
			const { re, im } = parseComplex(scalar(args[0]), readNormalCoefficient);
			if (re === 0 && im === 0) return fail(ERR.DIV0);
			// Excel takes the positive side of the branch cut even for an imaginary -0.
			return Math.atan2(im || 0, re);
		},
	),
	spec('IMCONJUGATE', C, 'IMCONJUGATE(inumber)', 'The complex conjugate.', 1, 1, (args) => {
		const input = scalar(args[0]);
		const { re, im, suffix } = parseComplex(input, readExcelCoefficient);
		if (typeof input === 'number' && re < 0 && re >= -MIN_NORMAL) return '-0';
		// Negation introduces no roundoff noise, so even small nonzero components are meaningful.
		return formatCoefficients(
			Math.abs(re) <= MIN_NORMAL ? 0 : re,
			Math.abs(im) <= MIN_NORMAL ? 0 : -im,
			suffix,
			true,
		);
	}),
	spec('IMEXP', C, 'IMEXP(inumber)', 'The exponential of a complex number.', 1, 1, (args) =>
		expForExcel(scalar(args[0])),
	),
	unary('IMLN', 'The natural logarithm of a complex number.', ln),
	unary('IMLOG10', 'The base-10 logarithm of a complex number.', (z) =>
		scale(ln(z), 1 / Math.LN10),
	),
	unary('IMLOG2', 'The base-2 logarithm of a complex number.', (z) => scale(ln(z), 1 / Math.LN2)),
	spec('IMSQRT', C, 'IMSQRT(inumber)', 'The square root of a complex number.', 1, 1, (args) => {
		const input = scalar(args[0]);
		const z = parseComplex(input);
		if (z.im !== 0) return formatComplex(polar(Math.sqrt(modulus(z)), argument(z) / 2, z.suffix));
		const re = typeof input === 'string' ? parseComplex(input, readExcelCoefficient).re : z.re;
		// Excel's real-axis path squares the coefficient in its normal double range first.
		const squared = re * re;
		if (!Number.isFinite(squared)) return fail(ERR.NUM);
		if (squared < MIN_NORMAL) return '0';
		const root = Math.sqrt(Math.sqrt(squared));
		if (re >= 0) return digits(root, true);
		// Desktop Excel's polar calculation retains this positive cosine residual on the negative axis.
		return formatCoefficients(root * 6.1257422745431e-17, root, z.suffix, true);
	}),
	unary('IMSIN', 'The sine of a complex number.', sin),
	unary('IMCOS', 'The cosine of a complex number.', cos),
	unary('IMTAN', 'The tangent of a complex number.', (z) => divide(sin(z), cos(z))),
	unary('IMSEC', 'The secant of a complex number.', (z) => reciprocal(cos(z))),
	unary('IMCSC', 'The cosecant of a complex number.', (z) => reciprocal(sin(z))),
	unary('IMCOT', 'The cotangent of a complex number.', (z) => divide(cos(z), sin(z))),
	unary('IMSINH', 'The hyperbolic sine of a complex number.', sinh),
	unary('IMCOSH', 'The hyperbolic cosine of a complex number.', cosh),
	unary('IMSECH', 'The hyperbolic secant of a complex number.', (z) => reciprocal(cosh(z))),
	unary('IMCSCH', 'The hyperbolic cosecant of a complex number.', (z) => reciprocal(sinh(z))),
	spec(
		'IMPOWER',
		C,
		'IMPOWER(inumber, number)',
		'A complex number raised to a power.',
		2,
		2,
		(args) => {
			const input = scalar(args[0]);
			const z = parseComplex(input);
			const n = num(args[1]);
			if (z.re === 0 && z.im === 0) return n > 0 ? '0' : fail(ERR.NUM);
			if (z.im === 0 && z.re > 0 && Number.isInteger(n)) {
				if (typeof input === 'string' && !excelComplexMagnitude(z.re, 0)) return fail(ERR.NUM);
				if (z.re < MIN_NORMAL || (typeof input === 'string' && z.re === MIN_NORMAL))
					return n > 0 ? '0' : fail(ERR.NUM);
				// Real powers do not need the complex division's squared norm.
				const value = z.re ** n;
				if (!Number.isFinite(value) || (n < 0 && value > 1 / MIN_NORMAL)) return fail(ERR.NUM);
				return value <= MIN_NORMAL ? '0' : digits(value, true);
			}
			if (Number.isInteger(n) && Math.abs(n) <= 64) return formatComplex(integerPower(z, n));
			return formatComplex(polar(modulus(z) ** n, argument(z) * n, z.suffix));
		},
	),
	spec(
		'IMDIV',
		C,
		'IMDIV(inumber1, inumber2)',
		'The quotient of two complex numbers.',
		2,
		2,
		(args) => {
			const a = parseComplex(scalar(args[0]));
			const b = parseComplex(scalar(args[1]));
			return divideForExcel(a, b);
		},
	),
	fold('IMSUM', 'The sum of complex numbers.', make(0, 0, undefined), addForExcel, {
		read: readNormalCoefficient,
		format: formatSum,
	}),
	fold('IMPRODUCT', 'The product of complex numbers.', make(1, 0, undefined), multiplyForExcel),
	spec(
		'IMSUB',
		C,
		'IMSUB(inumber1, inumber2)',
		'The difference of two complex numbers.',
		2,
		2,
		(args) => {
			const a = parseComplex(scalar(args[0]), readNormalCoefficient);
			const b = parseComplex(scalar(args[1]), readNormalCoefficient);
			const suffix = joined(a, b, ERR.NUM);
			const re = a.re - b.re;
			const im = a.im - b.im;
			const r = Number.isFinite(re) && Math.abs(re) > MIN_NORMAL ? re : 0;
			const i = Number.isFinite(im) && Math.abs(im) > MIN_NORMAL ? im : 0;
			// Excel flushes each out-of-range result independently. A real subnormal keeps its sign.
			return i === 0 && re < 0 && re >= -MIN_NORMAL ? '-0' : formatCoefficients(r, i, suffix, true);
		},
	),
];
