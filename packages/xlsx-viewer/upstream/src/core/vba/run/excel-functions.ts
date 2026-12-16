import { rangeSize } from '../../xlsx/address';
import { finite, toNumber } from '../../xlsx/formula/coerce';
import { aggregate } from '../../xlsx/formula/functions/aggregate';
import { ErrorSignal, type Scalar } from '../../xlsx/formula/values';
import { FunctionInputs, scalar } from './excel-functions-args';
import { conditional } from './excel-functions-if';
import { index, lookup, type RangeFactory } from './excel-functions-lookup';
import type { RangeReferences } from './excel-range';
import { excelValue, MAX_RANGE_ITEMS } from './excel-values';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters } from './office';
import type { VbaWireValue } from './wire';

// Use the formula engine's AGGREGATE codes, with Excel's VBA spelling.
const functions = {
	Average: 1,
	Count: 2,
	CountA: 3,
	Max: 4,
	Min: 5,
	Product: 6,
	StDev: 7,
	StDevP: 8,
	Sum: 9,
	Var: 10,
	VarP: 11,
	Median: 12,
	Mode: 13,
};
const params = Array.from({ length: 30 }, (_, i) => `Arg${i + 1}`);
interface WorksheetMethod {
	name: string;
	required: number;
	max: number;
	run: (args: readonly VbaWireValue[], input: FunctionInputs, range: RangeFactory) => VbaWireValue;
}

const methods: WorksheetMethod[] = [
	...Object.entries(functions).map(([name, code]): WorksheetMethod => ({
		name,
		required: 1,
		max: 30,
		run: (args, input) => ({ t: 'double', v: calculate(code, args, input.refs) }),
	})),
	{ name: 'Index', required: 2, max: 4, run: index },
	...(['Match', 'VLookup', 'HLookup'] as const).map((name): WorksheetMethod => ({
		name,
		required: name === 'Match' ? 2 : 3,
		max: name === 'Match' ? 3 : 4,
		run: (args, input) => lookup(name, args, input),
	})),
	...(['CountIf', 'SumIf', 'CountIfs', 'SumIfs'] as const).map((name): WorksheetMethod => ({
		name,
		required: name === 'SumIfs' ? 3 : 2,
		max: { CountIf: 2, SumIf: 3, CountIfs: 30, SumIfs: 29 }[name],
		run: (args, input) => conditional(name, args, input),
	})),
];
export const functionMembers = methods.map(({ name, required, max }) => ({
	name,
	get: true,
	required,
	params: params.slice(0, max),
}));

// Direct logicals and numeric text are numbers. In an array or reference they
// keep their cell types. Count ignores errors and nonnumeric direct text.
function direct(code: number, arg: VbaWireValue): Scalar {
	const value = scalar(arg);
	if (code === functions.CountA) return value;
	try {
		return toNumber(value);
	} catch (error) {
		if (code === functions.Count && error instanceof ErrorSignal) return value;
		throw error;
	}
}

function calculate(code: number, args: readonly VbaWireValue[], refs: RangeReferences): number {
	const values: Scalar[] = [];
	let remaining = MAX_RANGE_ITEMS;
	const reserve = (count: number) => {
		remaining -= count;
		if (remaining < 0) throw new VbaHostError(1004);
	};
	for (const arg of args) {
		if (arg.t === 'object') {
			const { sheet, areas } = refs.reference(arg);
			for (const area of areas) {
				reserve(rangeSize(area));
				for (let row = area.start.row; row <= area.end.row; row++)
					for (let col = area.start.col; col <= area.end.col; col++)
						values.push(sheet.read(row, col));
			}
		} else if (arg.t === 'array') {
			if (arg.bounds.length > 2) throw new VbaHostError(1004);
			reserve(arg.items.length);
			for (const item of arg.items) {
				if (item.t === 'null' || item.t === 'missing') throw new VbaHostError(13);
				values.push(item.t === 'empty' ? '' : scalar(item));
			}
		} else {
			values.push(direct(code, arg));
		}
	}
	return finite(aggregate(code, values));
}

export function excelFunctions(
	objects: VbaHostObjects,
	refs: RangeReferences,
	range: RangeFactory,
) {
	const getters = (strict: boolean) =>
		Object.fromEntries(
			methods.map(
				({ name, required, run }) =>
					[
						name,
						(args: readonly VbaWireValue[]): VbaWireValue => {
							try {
								// Excel trims trailing Null and omitted arguments.
								let end = args.length;
								while (end && (args[end - 1]!.t === 'null' || args[end - 1]!.t === 'missing'))
									end--;
								if (end < required) throw new VbaHostError(1004);
								return run(args.slice(0, end), new FunctionInputs(refs), range);
							} catch (error) {
								if (!(error instanceof ErrorSignal)) throw error;
								if (strict) throw new VbaHostError(1004);
								return excelValue(error.value);
							}
						},
					] as const,
			),
		);
	const worksheet = objects.add('WorksheetFunction', { get: officeGetters(getters(true)) });
	return { ...getters(false), WorksheetFunction: () => worksheet };
}
