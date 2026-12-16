import { toNumber } from '../coerce';
import { ERR, fail, type Scalar } from '../values';
import { int, scalar, spec } from './helpers';

type RomanForm = 0 | 1 | 2 | 3 | 4;
type Numeral = Readonly<{ value: number; text: string }>;

const SYMBOLS: readonly Numeral[] = [
	{ value: 1000, text: 'M' },
	{ value: 500, text: 'D' },
	{ value: 100, text: 'C' },
	{ value: 50, text: 'L' },
	{ value: 10, text: 'X' },
	{ value: 5, text: 'V' },
	{ value: 1, text: 'I' },
];

function buildTokens(form: RomanForm): readonly Numeral[] {
	return SYMBOLS.flatMap((high, index) => {
		// Each higher form permits one more lower symbol for subtraction.
		const first = index + 2 - (index % 2);
		const subtractors = SYMBOLS.slice(first, first + form + 1).reverse();
		return [
			high,
			...subtractors.map((low) => ({ value: high.value - low.value, text: low.text + high.text })),
		];
	});
}

const formTokens = [
	buildTokens(0),
	buildTokens(1),
	buildTokens(2),
	buildTokens(3),
	buildTokens(4),
] as const;

export function romanNumeral(number: number, form: RomanForm): string {
	let remaining = number;
	let text = '';
	for (const token of formTokens[form]) {
		const count = Math.trunc(remaining / token.value);
		if (count === 0) continue;
		text += token.text.repeat(count);
		remaining -= count * token.value;
	}
	return text;
}

function readForm(value: Scalar): RomanForm {
	if (typeof value === 'boolean') return value ? 0 : 4;
	const form = Math.trunc(toNumber(value));
	if (form === 0 || form === 1 || form === 2 || form === 3 || form === 4) return form;
	return fail(ERR.VALUE);
}

export const ROMAN_FUNCTION = spec(
	'ROMAN',
	'Math & Trig',
	'ROMAN(number, [form])',
	'Converts a number to Roman numerals (classic form).',
	1,
	2,
	(args) => {
		const number = int(args[0]);
		if (number < 0 || number > 3999) fail(ERR.VALUE);
		return romanNumeral(number, readForm(scalar(args[1])));
	},
);
