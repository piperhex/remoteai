import { windows1252CodePoint } from '../text/windows-1252';
import { formulaFailure, VisioFormulaError } from './formula';
import type { VisioFormulaAst, VisioFormulaReference, VisioFormulaValue } from './formula';
import {
	formatNumberPicture,
	formatNumericPictureEx,
	strSameEx,
	strSameExInvariant,
} from './formula-extra-functions';

/**
 * ShapeSheet string functions that work on text written in the formula itself. A cell's own text
 * (`TheText`, `Prop.Name`) is not known to the numeric evaluator, so a formula that reads one is
 * still refused. Behaviour at the edges (an out-of-range `MID` start, a missing `FIND`) was
 * recorded from Visio 16 with `scripts/office/visio/record-visio-formula-functions.ps1`.
 * https://learn.microsoft.com/en-us/office/client-developer/visio/mid-function
 */

/** Functions that return text; they may only appear as arguments of a numeric function. */
export const textResultFunctions: ReadonlySet<string> = new Set([
	'MID',
	'LEFT',
	'RIGHT',
	'UPPER',
	'LOWER',
	'TRIM',
	'REPT',
	'SUBSTITUTE',
	'REPLACE',
	'CHAR',
	'UNICHAR',
	'INDEX',
	'FORMAT',
	'FORMATEX',
	'SHAPETEXT',
]);
/** Functions that read text and return a number. */
export const textNumberFunctions: ReadonlySet<string> = new Set([
	'LEN',
	'FIND',
	'STRSAME',
	'STRSAMEEX',
	'LOOKUP',
]);

/** The list separator Visio uses between the items of `LOOKUP` and `INDEX` lists. */
const LIST_SEPARATOR = ';';

export interface VisioTextContext {
	/** Evaluate a numeric argument (counted against the evaluation limits). */
	number(node: VisioFormulaAst): VisioFormulaValue;
	/** The plain text of a `TheText` reference, or undefined when it cannot be known. */
	textOf?(reference: VisioFormulaReference): string | undefined;
	/** Count one evaluation step. */
	tick(): void;
	/** Reserve UTF-16 output from repeat operations before allocating it. */
	reserveRepeatedText(units: number): void;
}

const unsupported = (message: string): never => formulaFailure('unsupported', message);

function integer(context: VisioTextContext, node: VisioFormulaAst, name: string): number {
	const value = context.number(node);
	if (value.unit !== 'scalar') return formulaFailure('unit', `${name} requires a plain number`);
	return Math.trunc(value.value);
}

function hasArgument(node: VisioFormulaAst | undefined): node is VisioFormulaAst {
	return node !== undefined && (node.kind !== 'string' || !node.omitted);
}

const DECIMAL_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/u;

function numericTextOption(value: string): number | undefined {
	const normalized = value.trim().toLowerCase();
	if (normalized === 'true') return 1;
	if (normalized === 'false') return 0;
	if (DECIMAL_TEXT.test(normalized)) {
		const numeric = Number(normalized);
		if (Number.isFinite(numeric)) return numeric;
	}
	return undefined;
}

function asciiTextNumber(source: string, name: 'UNICHAR' | 'REPT'): number {
	// Trim ASCII spaces only. Do not parse generated text as a ShapeSheet expression.
	if (/[^\x20-\x7e]/u.test(source))
		return unsupported(`${name} argument could not be evaluated as a scalar`);
	const value = source.trim().toLowerCase();
	if (value === 'true') return 1;
	if (value === 'false' || (name === 'UNICHAR' && value === '')) return 0;
	if (DECIMAL_TEXT.test(value)) return Number(value);
	if (/^[+-]?0x[\da-f]+$/u.test(value)) {
		const unsigned = Number(value.replace(/^[+-]/u, ''));
		return value.startsWith('-') ? -unsigned : unsigned;
	}
	return unsupported(`${name} argument could not be evaluated as a scalar`);
}

/** Whether the supported syntax yields text rather than a numeric cell value. */
export function isFormulaTextValue(node: VisioFormulaAst): boolean {
	return (
		node.kind === 'string' ||
		(node.kind === 'binary' && node.operator === '&') ||
		(node.kind === 'call' && textResultFunctions.has(node.name))
	);
}

function unicharScalarNumber(node: VisioFormulaAst, context: VisioTextContext): number {
	let argument: VisioFormulaValue;
	try {
		argument = context.number(node);
	} catch (error) {
		// An unknown coercion must not accidentally trigger an IFERROR fallback.
		if (error instanceof VisioFormulaError && error.code === 'value')
			return unsupported('UNICHAR argument could not be evaluated as a scalar');
		throw error;
	}
	if (argument.unit !== 'scalar') return unsupported('UNICHAR with a unit-bearing argument');
	return argument.value;
}

function substituteOccurrence(context: VisioTextContext, node: VisioFormulaAst): number {
	if (node.kind !== 'string') return integer(context, node, 'SUBSTITUTE') >>> 0;
	if (node.value.trim() === '') return formulaFailure('value', 'SUBSTITUTE occurrence is empty');
	const occurrence = numericTextOption(node.value);
	if (occurrence === undefined) return unsupported('SUBSTITUTE occurrence with unrecognised text');
	return Math.trunc(occurrence) >>> 0;
}

/** True for `TheText` and `Sheet.N!TheText`. */
export const isTheText = (node: VisioFormulaAst): boolean =>
	node.kind === 'reference' && node.reference.cell.toLowerCase() === 'thetext';

/** The text of an argument: a literal, a text function, `&`, or a plain number written out. */
export function evaluateFormulaText(
	node: VisioFormulaAst,
	context: VisioTextContext,
	depth = 0,
): string {
	context.tick();
	if (depth > 64) return formulaFailure('limit', 'Formula evaluation limit');
	const text = (child: VisioFormulaAst | undefined, name: string) => {
		if (!child) return formulaFailure('arity', `Invalid ${name} argument count`);
		return evaluateFormulaText(child, context, depth + 1);
	};
	if (node.kind === 'string') return node.value;
	if (node.kind === 'binary' && node.operator === '&')
		return text(node.left, '&') + text(node.right, '&');
	if (node.kind === 'reference' && isTheText(node)) {
		const read = context.textOf?.(node.reference);
		return read === undefined ? unsupported('Text read from a cell') : read;
	}
	if (node.kind !== 'call') {
		// A number is written the way Visio writes it in a joined string: plain, no unit.
		let value: VisioFormulaValue;
		try {
			value = context.number(node);
		} catch (error) {
			if (node.kind === 'reference') return unsupported('Text read from a cell');
			throw error;
		}
		if (value.unit !== 'scalar') return unsupported('Text from a number with a unit');
		return String(value.value);
	}
	const { name, args } = node;
	const arity = (min: number, max = min) => {
		if (args.length < min || args.length > max)
			return formulaFailure('arity', `Invalid ${name} argument count`);
	};
	if (!textResultFunctions.has(name)) {
		// A numeric call (a number joined into a string, INT(...) and so on).
		const value = context.number(node);
		if (value.unit !== 'scalar') return unsupported('Text from a number with a unit');
		return String(value.value);
	}
	if (name === 'SHAPETEXT') {
		// SHAPETEXT(TheText) or SHAPETEXT(Sheet.N!TheText): the plain text of a shape.
		arity(1);
		const target = args[0]!;
		if (!isTheText(target)) return unsupported('SHAPETEXT of something other than TheText');
		return text(target, name);
	}
	if (name === 'MID') {
		arity(3);
		const source = text(args[0], name),
			// Native Visio uses the low 32 bits of scalar indexes after truncation.
			start = integer(context, args[1]!, name) >>> 0,
			length = integer(context, args[2]!, name) >>> 0;
		if (start === 0) return formulaFailure('value', 'MID start must be at least 1');
		const offset = start - 1;
		return source.slice(offset, offset + length);
	}
	if (name === 'LEFT' || name === 'RIGHT') {
		arity(1, 2);
		const source = text(args[0], name);
		const count = args[1] ? integer(context, args[1], name) : 1;
		// Visio returns the entire input when the truncated count is negative.
		if (count < 0) return source;
		if (count === 0) return '';
		return name === 'LEFT' ? source.slice(0, count) : source.slice(-count);
	}
	if (name === 'UPPER' || name === 'LOWER') {
		arity(1);
		const source = text(args[0], name);
		return name === 'UPPER' ? source.toUpperCase() : source.toLowerCase();
	}
	if (name === 'TRIM') {
		arity(1);
		const source = text(args[0], name);
		// Visio retains the first character in interior runs and also treats U+180E as whitespace.
		return source.replace(/[\p{White_Space}\u180e]+/gu, (run, offset: number) =>
			offset === 0 || offset + run.length === source.length ? '' : run.charAt(0),
		);
	}
	if (name === 'REPT') {
		arity(2);
		const argument = args[1]!;
		const count = isFormulaTextValue(argument)
			? { value: asciiTextNumber(text(argument, name), name), unit: 'scalar' }
			: context.number(argument);
		if (count.unit !== 'scalar' || !Number.isFinite(count.value) || count.value < 0)
			return unsupported('REPT needs a nonnegative scalar count');
		const source = text(args[0], name);
		const repeats = Math.trunc(count.value);
		if (repeats === 0 || source.length === 0) return '';
		context.reserveRepeatedText(source.length * repeats);
		return source.repeat(repeats);
	}
	if (name === 'SUBSTITUTE') {
		arity(3, 5);
		const source = text(args[0], name),
			find = text(args[1], name),
			replacement = text(args[2], name);
		const instance = hasArgument(args[3]) ? substituteOccurrence(context, args[3]) : undefined;
		const ignoreCase = hasArgument(args[4]) && textSearchIgnoreCase(context, args[4], name);
		if (instance === 0) return formulaFailure('value', 'SUBSTITUTE occurrence must be at least 1');
		if (find === '') return source;
		if (ignoreCase && (/\P{ASCII}/u.test(find) || /\P{ASCII}/u.test(source)))
			return unsupported('SUBSTITUTE with locale-dependent case conversion');
		if (instance === undefined && !ignoreCase) return source.split(find).join(replacement);
		const haystack = ignoreCase ? source.toLowerCase() : source,
			needle = ignoreCase ? find.toLowerCase() : find;
		if (instance !== undefined) {
			let at = -1;
			for (let seen = 0; seen < instance; seen++) {
				// Visio counts overlapping starts when a single occurrence is requested.
				at = haystack.indexOf(needle, at + 1);
				if (at < 0) return source;
			}
			return source.slice(0, at) + replacement + source.slice(at + find.length);
		}
		const parts: string[] = [];
		let start = 0;
		for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, start)) {
			parts.push(source.slice(start, at), replacement);
			start = at + find.length;
		}
		parts.push(source.slice(start));
		return parts.join('');
	}
	if (name === 'REPLACE') {
		arity(4);
		const source = text(args[0], name),
			start = integer(context, args[1]!, name) >>> 0,
			count = integer(context, args[2]!, name) >>> 0,
			insert = text(args[3], name);
		if (start === 0) return formulaFailure('value', 'REPLACE start must be at least 1');
		const offset = start - 1;
		return source.slice(0, offset) + insert + source.slice(offset + count);
	}
	if (name === 'CHAR') {
		arity(1);
		const code = integer(context, args[0]!, name);
		if (code < 1 || code > 255) return formulaFailure('value', 'CHAR requires 1 to 255');
		// Desktop Visio on Western Windows uses Windows-1252, retaining its unmapped C1 bytes.
		return String.fromCharCode(windows1252CodePoint(code));
	}
	if (name === 'UNICHAR') {
		arity(1);
		const argument = args[0]!;
		const value = isFormulaTextValue(argument)
			? asciiTextNumber(text(argument, name), name)
			: unicharScalarNumber(argument, context);
		// Visio truncates to a signed 32-bit integer, then outputs one UTF-16 code unit.
		const code = Math.trunc(value);
		const unit = code & 0xffff;
		if (code < -0x8000_0000 || code > 0x7fff_ffff || unit === 0)
			return formulaFailure('value', 'UNICHAR requires a nonzero UTF-16 code unit');
		return String.fromCharCode(unit);
	}
	if (name === 'FORMAT') {
		// FORMAT(number, picture): numeric pictures only (formula-extra-functions.ts).
		arity(2);
		return formatNumberPicture(context.number(args[0]!), text(args[1], name));
	}
	if (name === 'FORMATEX') {
		arity(2, 4);
		const unit = (node: VisioFormulaAst | undefined) => {
			if (!hasArgument(node)) return undefined;
			if (node.kind !== 'string') return unsupported('FORMATEX requires literal unit names');
			return node.value;
		};
		if (isFormulaTextValue(args[0]!)) return unsupported('FORMATEX with text expression');
		return formatNumericPictureEx(
			context.number(args[0]!),
			text(args[1], name),
			unit(args[2]),
			unit(args[3]),
		);
	}
	// INDEX(i, list[, delimiter]): the zero-based item, or empty if not present.
	arity(2, 3);
	const index = integer(context, args[0]!, name);
	if (args.length === 3 && (index < -0x8000_0000 || index > 0x7fff_ffff))
		return unsupported('INDEX with a delimiter requires a signed 32-bit index');
	const list = text(args[1], name);
	const separator = args[2];
	let delimiter = LIST_SEPARATOR;
	if (hasArgument(separator)) {
		if (!isFormulaTextValue(separator)) return unsupported('INDEX requires a text delimiter');
		delimiter = text(separator, name) || LIST_SEPARATOR;
	}
	const items = list.split(delimiter);
	return index >= 0 && index < items.length ? items[index]! : '';
}

function textSearchIgnoreCase(
	context: VisioTextContext,
	node: VisioFormulaAst,
	name: 'FIND' | 'SUBSTITUTE',
): boolean {
	if (node.kind !== 'string') return context.number(node).value !== 0;
	if (node.value.trim() === '') return formulaFailure('value', `${name} ignore_case is empty`);
	const numeric = numericTextOption(node.value);
	return numeric === undefined
		? unsupported(`${name} ignore_case with unrecognised text`)
		: numeric !== 0;
}

/** `LEN`, `FIND`, `STRSAME` and `LOOKUP`: numeric results of text arguments. */
export function evaluateTextNumberFunction(
	name: string,
	args: readonly VisioFormulaAst[],
	context: VisioTextContext,
): VisioFormulaValue {
	const arity = (min: number, max = min) => {
		if (args.length < min || args.length > max)
			return formulaFailure('arity', `Invalid ${name} argument count`);
	};
	const text = (index: number) => evaluateFormulaText(args[index]!, context, 1);
	const scalar = (value: number): VisioFormulaValue => ({ value, unit: 'scalar' });
	if (name === 'LEN') {
		arity(1);
		return scalar(text(0).length);
	}
	if (name === 'FIND') {
		arity(2, 4);
		const find = text(0),
			within = text(1);
		const start = hasArgument(args[2]) ? integer(context, args[2], name) >>> 0 : 1;
		const ignoreCase = hasArgument(args[3]) && textSearchIgnoreCase(context, args[3], 'FIND');
		if (start === 0 || (find !== '' && start > within.length))
			return formulaFailure('value', 'FIND start is outside the text');
		if (find === '') return scalar(Math.min(start, within.length + 1));
		if (ignoreCase && (/\P{ASCII}/u.test(find) || /\P{ASCII}/u.test(within)))
			return unsupported('FIND with locale-dependent case conversion');
		const at = ignoreCase
			? within.toLowerCase().indexOf(find.toLowerCase(), start - 1)
			: within.indexOf(find, start - 1);
		if (at < 0) return formulaFailure('value', 'FIND did not find the text');
		return scalar(at + 1);
	}
	if (name === 'STRSAME') {
		// A third argument other than 0 ignores case.
		arity(2, 3);
		const a = text(0),
			b = text(1);
		const ignoreCase = args[2] ? context.number(args[2]).value !== 0 : false;
		return scalar(ignoreCase ? Number(a.toLowerCase() === b.toLowerCase()) : Number(a === b));
	}
	if (name === 'STRSAMEEX') {
		arity(3, 4);
		// Keep compatibility with existing three-argument callers; Visio writes locale, flags.
		if (args.length === 3)
			return scalar(Number(strSameEx(text(0), text(1), context.number(args[2]!).value)));
		const locale = args[2]!;
		if (locale.kind !== 'number' || locale.unit !== 'scalar' || locale.value !== 0)
			return unsupported('STRSAMEEX requires the invariant locale (0)');
		const flagsNode = args[3]!;
		if (flagsNode.kind === 'string') return unsupported('STRSAMEEX requires scalar flags');
		const flags = context.number(flagsNode);
		if (flags.unit !== 'scalar') return unsupported('STRSAMEEX requires scalar flags');
		return scalar(Number(strSameExInvariant(text(0), text(1), flags.value)));
	}
	// LOOKUP(text, list): the zero-based place of the first item that matches without regard to
	// case, or -1.
	arity(2);
	const wanted = text(0).toLowerCase();
	return scalar(
		text(1)
			.split(LIST_SEPARATOR)
			.findIndex((item) => item.toLowerCase() === wanted),
	);
}
