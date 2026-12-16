import { directRgbArgument, explicitRgbReaders, supported, traverse } from './formula-analyze';
import { evaluateBound } from './formula-bound';
import { binaryOperator as binary, evaluatedShapeFrame } from './formula-operators';
import {
	finiteFormulaValue as finite,
	compatibleFormulaUnits as compatible,
	formulaSquareRootUnit,
} from './formula-arithmetic';
import {
	numericFormulaFunctions,
	evaluateNumericFormulaFunction,
} from './formula-numeric-functions';
import {
	evaluateFormulaText,
	evaluateTextNumberFunction,
	isFormulaTextValue,
	textNumberFunctions,
	textResultFunctions,
} from './formula-text-functions';
import {
	angleToLocal,
	dateTimePartFunctions,
	hasDayOfYearDateLocale,
	localToParent,
	visioDateTime,
	visioDateTimePart,
	visioDateFromComponents,
	visioDateValue,
	visioFormulaLocaleDateSerial,
	visioLocalizedDayOfYearSerial,
	visioTimeSerial,
	visioTimeValue,
	visioWeekday,
} from './formula-extra-functions';
import { mathFormulaFunctions, evaluateMathFormulaFunction } from './formula-math-functions';
import { formulaFailure, formulaLimit, parseVisioFormula, VisioFormulaError } from './formula';
import type {
	VisioFormulaAst,
	VisioFormulaLimits,
	VisioFormulaReference,
	VisioFormulaValue,
} from './formula';

/** ShapeSheet uses rounded integer channel offsets, not a final rounded HSL hue. */
function visioRgbHue(red: number, green: number, blue: number): number {
	const highest = Math.max(red, green, blue);
	const span = highest - Math.min(red, green, blue);
	if (span === 0) return 0;
	// Desktop Visio adds the upper half of the span before integer division, including odd spans.
	const half = Math.ceil(span / 2);
	const offset = (channel: number) => Math.floor(((highest - channel) * 40 + half) / span);
	const hue =
		highest === red
			? offset(blue) - offset(green)
			: highest === green
				? 80 + offset(red) - offset(blue)
				: 160 + offset(green) - offset(red);
	return (hue + 240) % 240;
}

const MAX_REPEATED_TEXT_UNITS = 8192;
// Desktop Visio 16 gives the same results for supported year-first dates and ASCII clocks.
const VERIFIED_DATE_TIME_LCIDS = new Set([0, 1031, 1033, 1041, 1043, 2057, 3081]);

export function evaluateVisioFormula(
	source: string | VisioFormulaAst,
	resolve: (reference: VisioFormulaReference) => VisioFormulaValue,
	limits: VisioFormulaLimits = {},
): VisioFormulaValue {
	const ast = typeof source === 'string' ? parseVisioFormula(source, limits) : source;
	const maxSteps = formulaLimit(limits.maxSteps, 8192),
		maxDepth = formulaLimit(limits.maxDepth, 64);
	// Validate caller-supplied ASTs as well as parsed ones before recursive evaluation.
	traverse(ast, limits, () => {});
	let steps = 0;
	let repeatedTextUnits = 0;
	const shapeFrame = (sheet: VisioFormulaAst) => evaluatedShapeFrame(sheet, resolve);
	const evaluate = (node: VisioFormulaAst, depth = 0): VisioFormulaValue => {
		if (++steps > maxSteps || depth > maxDepth)
			return formulaFailure('limit', 'Formula evaluation limit');
		limits.onStep?.();
		if (node.kind === 'number') return finite({ value: node.value, unit: node.unit });
		if (node.kind === 'string')
			return formulaFailure('value', 'String results are outside the numeric formula subset');
		if (node.kind === 'reference') return finite(resolve(node.reference));
		if (node.kind === 'unary') {
			const result = evaluate(node.operand, depth + 1);
			return finite({
				value: node.operator === '-' ? -result.value : result.value,
				unit: result.unit,
			});
		}
		if (node.kind === 'binary') {
			let left = evaluate(node.left, depth + 1),
				right = evaluate(node.right, depth + 1);
			if (limits.bareLengths && (node.operator === '+' || node.operator === '-')) {
				if (left.unit === 'length' && right.unit === 'scalar' && node.right.kind === 'number')
					right = { ...right, unit: 'length' };
				else if (right.unit === 'length' && left.unit === 'scalar' && node.left.kind === 'number')
					left = { ...left, unit: 'length' };
			}
			return binary(node.operator, left, right);
		}
		const name = node.name;
		if ((name === 'TEXTWIDTH' || name === 'TEXTHEIGHT') && limits.text) {
			const text = node.args[0];
			const count = node.args.length;
			if (
				text?.kind !== 'reference' ||
				text.reference.shapeId !== undefined ||
				text.reference.cell.toLowerCase() !== 'thetext' ||
				count > 2 ||
				(name === 'TEXTHEIGHT' && count !== 2)
			)
				return formulaFailure('unsupported', `Unsupported ${name} arguments`);
			const limit = count === 2 ? evaluate(node.args[1]!, depth + 1) : undefined;
			if (limit && limit.unit !== 'length' && limit.unit !== 'scalar')
				return formulaFailure('unit', `${name} requires a length`);
			const value =
				name === 'TEXTWIDTH' ? limits.text.width(limit?.value) : limits.text.height(limit!.value);
			if (value === undefined)
				return formulaFailure('unsupported', 'The text cannot be measured reliably');
			return finite({ value, unit: 'length' });
		}
		if (!supported.has(name) && !(name === 'HASCATEGORY' && limits.shapeCategories))
			return formulaFailure('unsupported', `Unsupported function ${name}`);
		const arity = (min: number, max = min) => {
			if (node.args.length < min || node.args.length > max)
				return formulaFailure('arity', `Invalid ${name} argument count`);
		};
		const arg = (index: number) => evaluate(node.args[index]!, depth + 1);
		if (name === 'TYPE') {
			arity(0);
			const value = limits.objectType?.();
			if (value === undefined)
				return formulaFailure('unsupported', 'TYPE requires proven local shape context');
			return { value, unit: 'scalar' };
		}
		if (name === 'IS1D') {
			arity(0);
			const result = limits.oneDimensional?.();
			if (result === undefined)
				return formulaFailure('unsupported', 'IS1D requires proven local shape context');
			return { value: result ? 1 : 0, unit: 'scalar' };
		}
		if (name === 'PAGENUMBER' || name === 'PAGECOUNT') {
			arity(0);
			const value = name === 'PAGENUMBER' ? limits.pageNumber : limits.pageCount;
			if (value === undefined || !Number.isSafeInteger(value) || value < 0)
				return formulaFailure('context', `${name} requires a valid document context`);
			return { value, unit: 'scalar' };
		}
		const textContext = {
			number: (child: VisioFormulaAst) => evaluate(child, depth + 1),
			...(limits.textOf ? { textOf: limits.textOf } : {}),
			tick: () => {
				if (++steps > maxSteps) formulaFailure('limit', 'Formula evaluation limit');
			},
			reserveRepeatedText: (units: number) => {
				if (units > MAX_REPEATED_TEXT_UNITS - repeatedTextUnits)
					formulaFailure('limit', 'Formula repeated text limit');
				repeatedTextUnits += units;
			},
		};
		if (name === 'HASCATEGORY') {
			arity(1);
			const argument = node.args[0]!;
			if (!limits.shapeCategories || !isFormulaTextValue(argument))
				return formulaFailure('unsupported', 'HASCATEGORY requires a proven local list and text');
			const category = evaluateFormulaText(argument, textContext, 1);
			if (
				!category ||
				category.length > 1024 ||
				/[^\x20-\x7e]/u.test(category) ||
				category.includes(';') ||
				category.trim() !== category
			)
				return formulaFailure('unsupported', 'HASCATEGORY requires one unpadded ASCII category');
			for (const entry of limits.shapeCategories) {
				textContext.tick();
				if (entry === category) return { value: 1, unit: 'scalar' };
			}
			return { value: 0, unit: 'scalar' };
		}
		if (textNumberFunctions.has(name))
			return evaluateTextNumberFunction(name, node.args, textContext);
		if (name === 'INDIRECT') {
			// INDIRECT(address): the value of the cell a text address names, read from this shape.
			arity(1);
			const target = parseVisioFormula(evaluateFormulaText(node.args[0]!, textContext, 1));
			if (target.kind !== 'reference')
				return formulaFailure('value', 'INDIRECT needs a cell address');
			return finite(resolve(target.reference));
		}
		if (name === 'EVALCELL') {
			// EVALCELL(cell[, fallback]): the result of the cell's formula, evaluated here. A text
			// argument is an address (as INDIRECT); the optional second argument stands in on a
			// value error.
			arity(1, 2);
			const first = node.args[0]!;
			try {
				if (first.kind === 'reference' || first.kind === 'number') return arg(0);
				const target = parseVisioFormula(evaluateFormulaText(first, textContext, 1));
				if (target.kind !== 'reference')
					return formulaFailure('value', 'EVALCELL needs a cell address');
				return finite(resolve(target.reference));
			} catch (error) {
				if (node.args.length === 2 && error instanceof VisioFormulaError && error.code !== 'limit')
					return arg(1);
				throw error;
			}
		}
		if (name === 'DATE') {
			// DATE(year, month, day): an OLE date serial; the unit keeps it from posing as a plain number.
			arity(3);
			const [year, month, day] = node.args.map((_, index) => {
				const part = arg(index);
				if (part.unit !== 'scalar') return formulaFailure('unit', 'DATE requires plain numbers');
				return part.value;
			});
			return { value: visioDateFromComponents(year!, month!, day!), unit: 'time' };
		}
		if (name === 'TIME') {
			arity(3);
			if (node.args.some((part) => part.kind === 'string'))
				return formulaFailure('unsupported', 'TIME with text arguments');
			return visioTimeSerial({ hour: arg(0), minute: arg(1), second: arg(2) });
		}
		if (
			dateTimePartFunctions.has(name) ||
			name === 'DATEVALUE' ||
			name === 'DATETIME' ||
			name === 'TIMEVALUE' ||
			name === 'WEEKDAY'
		) {
			if (name === 'DATETIME' && node.args.length === 0)
				return formulaFailure('value', 'DATETIME requires a date');
			arity(1, 2);
			const locale = node.args[1];
			const first = node.args[0]!;
			let dateLocale: number | undefined;
			if (locale && !(locale.kind === 'string' && locale.omitted)) {
				if (
					locale.kind !== 'number' ||
					locale.unit !== 'scalar' ||
					(!VERIFIED_DATE_TIME_LCIDS.has(locale.value) &&
						!(name === 'DAYOFYEAR' && hasDayOfYearDateLocale(locale.value)))
				)
					return formulaFailure('unsupported', name + ' with an unverified locale argument');
				dateLocale = locale.value;
			}
			if (name === 'TIMEVALUE' && first.kind === 'string' && first.omitted)
				return formulaFailure('unsupported', 'TIMEVALUE with an omitted date');
			let date = isFormulaTextValue(first) ? evaluateFormulaText(first, textContext, 1) : arg(0);
			if (dateLocale !== undefined) {
				const localized =
					name === 'DAYOFYEAR' && typeof date === 'string'
						? visioLocalizedDayOfYearSerial(date, dateLocale)
						: undefined;
				const value =
					typeof date === 'string' ? (localized ?? visioFormulaLocaleDateSerial(date)) : undefined;
				if (value === undefined)
					return formulaFailure(
						'unsupported',
						name + ' with a locale requires supported year-first date or clock text',
					);
				date = { value, unit: 'time' };
			}
			if (name === 'DATETIME') return visioDateTime(date);
			if (name === 'DATEVALUE') return visioDateValue(date);
			if (name === 'TIMEVALUE') return visioTimeValue(date);
			if (name === 'WEEKDAY') return visioWeekday(date);
			return visioDateTimePart(name, date);
		}
		if (name === 'SHEETREF' || name === 'LOCTOPAR')
			return formulaFailure('unsupported', `${name} does not return a number`);
		if (explicitRgbReaders.includes(name)) {
			// Work directly from the RGB channels; do not allocate or guess a document palette index.
			// https://learn.microsoft.com/en-us/office/client-developer/visio/red-function
			arity(1);
			const rgb = directRgbArgument(node);
			if (!rgb) return formulaFailure('unsupported', `${name} requires an explicit RGB color`);
			const components = rgb.args.map((part) => {
				const { unit, value } = evaluate(part, depth + 2);
				if (unit !== 'scalar' || !Number.isInteger(value) || value < 0 || value > 255)
					return formulaFailure('unsupported', 'RGB channels must be integers from 0 to 255');
				return value;
			});
			if (name === 'HUE') {
				return {
					value: visioRgbHue(components[0]!, components[1]!, components[2]!),
					unit: 'scalar',
				};
			}
			if (name === 'SAT' || name === 'LUM') {
				const darkest = Math.min(...components);
				const lightest = Math.max(...components);
				const sum = lightest + darkest;
				const luminosity = Math.round((sum * 120) / 255);
				if (name === 'LUM') return { value: luminosity, unit: 'scalar' };
				if (lightest === darkest) return { value: 0, unit: 'scalar' };
				// Native Visio selects the saturation denominator using the rounded luminosity.
				const scale = luminosity <= 120 ? sum : 510 - sum;
				return { value: Math.round(((lightest - darkest) * 240) / scale), unit: 'scalar' };
			}
			return { value: components[explicitRgbReaders.indexOf(name)]!, unit: 'scalar' };
		}
		if (name === 'ANGLETOLOC') {
			arity(2);
			const angle = arg(1);
			if (angle.unit !== 'angle' && angle.unit !== 'scalar')
				return formulaFailure('unit', 'ANGLETOLOC requires an angle');
			return { value: angleToLocal(shapeFrame(node.args[0]!), angle.value), unit: 'angle' };
		}
		if (textResultFunctions.has(name) || name === 'PNT')
			return formulaFailure('unsupported', `${name} does not return a number`);
		if (name === 'PNTX' || name === 'PNTY') {
			// PNT(x, y) builds a point; its coordinates are read straight back with PNTX / PNTY.
			arity(1);
			const point = node.args[0]!;
			if (point.kind === 'call' && point.name === 'LOCTOPAR') {
				// LOCTOPAR(SHEETREF(), x, y): the point in the parent's coordinates.
				if (point.args.length !== 3)
					return formulaFailure('arity', 'Invalid LOCTOPAR argument count');
				const [x, y] = [1, 2].map((index) => {
					const part = evaluate(point.args[index]!, depth + 2);
					if (part.unit !== 'scalar' && part.unit !== 'length')
						return formulaFailure('unit', 'LOCTOPAR requires lengths');
					return part.value;
				});
				const parent = localToParent(shapeFrame(point.args[0]!), x!, y!);
				return finite({ value: parent[name === 'PNTX' ? 0 : 1], unit: 'length' });
			}
			if (point.kind !== 'call' || point.name !== 'PNT')
				return formulaFailure('unsupported', `${name} of something other than PNT(x,y)`);
			if (point.args.length !== 2) return formulaFailure('arity', 'Invalid PNT argument count');
			const [x, y] = point.args.map((coordinate) => evaluate(coordinate, depth + 2));
			const picked = name === 'PNTX' ? x! : y!;
			for (const item of [x!, y!])
				if (item.unit !== 'scalar' && item.unit !== 'length')
					return formulaFailure('unit', 'PNT requires lengths');
			return finite({ value: picked.value, unit: 'length' });
		}
		if (name === 'NA') {
			arity(0);
			return formulaFailure('na', 'Unavailable ShapeSheet value');
		}
		if (
			name === 'ISERROR' ||
			name === 'IFERROR' ||
			name === 'ISERR' ||
			name === 'ISERRNA' ||
			name === 'ISERRVALUE'
		) {
			const fallback = name === 'IFERROR';
			arity(fallback ? 2 : 1);
			if (name === 'ISERRVALUE' && node.args[0]?.kind !== 'reference')
				return formulaFailure('unsupported', 'ISERRVALUE requires a direct cell reference');
			try {
				const result = arg(0);
				return fallback ? result : { value: 0, unit: 'scalar' };
			} catch (error) {
				// A known cell error is not an evaluator limit, unsupported function, or missing
				// input. The guards must not turn those uncertain calculations into valid values.
				if (
					!(error instanceof VisioFormulaError) ||
					(error.code !== 'value' &&
						error.code !== 'na' &&
						error.code !== 'saved-cell-error' &&
						error.code !== 'saved-value-error')
				)
					throw error;
				if (fallback) return arg(1);
				if (name === 'ISERRVALUE') {
					// The evaluator's generic value failure also covers divide-by-zero and
					// invalid numeric caches. Only a proven value error may produce TRUE.
					if (error.code === 'value')
						return formulaFailure('unsupported', 'ISERRVALUE requires a known cell error type');
					return { value: error.code === 'saved-value-error' ? 1 : 0, unit: 'scalar' };
				}
				const unavailable = error.code === 'na';
				const match = name === 'ISERROR' || (name === 'ISERRNA' ? unavailable : !unavailable);
				return { value: match ? 1 : 0, unit: 'scalar' };
			}
		}
		if (numericFormulaFunctions.has(name))
			return evaluateNumericFormulaFunction(
				name,
				node.args.map((_, index) => arg(index)),
			);
		if (name === 'INT' && node.args.length === 1) {
			// INT(INDEX(n, "a;b;c")): the whole number a list lookup's text reads as.
			const inner = node.args[0]!;
			if (inner.kind === 'call' && textResultFunctions.has(inner.name)) {
				const read = Number(evaluateFormulaText(inner, textContext, 1).trim());
				if (!Number.isFinite(read))
					return formulaFailure('value', 'INT of text that is not a number');
				return finite({ value: Math.floor(read), unit: 'scalar' });
			}
		}
		if (mathFormulaFunctions.has(name))
			return evaluateMathFormulaFunction(
				name,
				node.args.map((_, index) => arg(index)),
			);
		if (name === 'PI') {
			arity(0);
			return { value: Math.PI, unit: 'scalar' };
		}
		if (name === 'GUARD') {
			arity(1);
			return arg(0);
		}
		if (name === 'IF') {
			arity(3);
			const condition = arg(0);
			if (condition.unit !== 'scalar') return formulaFailure('unit', 'IF condition must be scalar');
			return arg(condition.value === 0 ? 2 : 1);
		}
		if (name === 'MIN' || name === 'MAX') {
			arity(1, 1024);
			const args = node.args.map((_, i) => arg(i));
			let result = args[0]!;
			for (const item of args.slice(1)) {
				const unit = compatible(result, item);
				result = {
					value:
						name === 'MIN'
							? Math.min(result.value, item.value)
							: Math.max(result.value, item.value),
					unit,
				};
			}
			return finite(result);
		}
		if (name === 'BOUND') return evaluateBound(node.args, arg);
		if (name === 'ATAN2') {
			arity(2);
			const y = arg(0),
				x = arg(1);
			// Native connector calculations can pair an explicit length with a bare number.
			// Length values are already normalized to inches at the formula boundary.
			const scalarAndLength =
				(y.unit === 'scalar' && x.unit === 'length') ||
				(y.unit === 'length' && x.unit === 'scalar');
			if (!scalarAndLength) compatible(y, x);
			return { value: Math.atan2(y.value, x.value), unit: 'angle' };
		}
		if (name === 'SIGN') {
			arity(1, 2);
			const value = arg(0);
			const fuzz = node.args.length === 2 ? arg(1) : { value: 1e-9, unit: 'scalar' as const };
			// Native dimensional SIGN carries a result unit. Do not extend that path
			// to signed fuzz without also proving its dependent expressions.
			if (
				(fuzz.unit !== 'scalar' && fuzz.unit !== value.unit) ||
				(fuzz.value < 0 && value.unit !== 'scalar')
			)
				return formulaFailure('unit', 'Invalid SIGN fuzz');
			return {
				value: Math.abs(value.value) <= Math.abs(fuzz.value) ? 0 : Math.sign(value.value),
				unit: 'scalar',
			};
		}
		arity(1);
		const value = arg(0);
		if (name === 'ABS') return { value: Math.abs(value.value), unit: value.unit };
		if (name === 'SQRT') {
			return finite({ value: Math.sqrt(value.value), unit: formulaSquareRootUnit(value.unit) });
		}
		if (value.unit !== 'angle' && value.unit !== 'scalar')
			return formulaFailure('unit', `${name} requires radians`);
		return finite({
			value:
				name === 'SIN'
					? Math.sin(value.value)
					: name === 'COS'
						? Math.cos(value.value)
						: Math.tan(value.value),
			unit: 'scalar',
		});
	};
	return evaluate(ast);
}

export { analyzeVisioFormula, isClassifiedVisioFunction } from './formula-analyze';
export type { VisioFormulaAnalysis } from './formula-analyze';
