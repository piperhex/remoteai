import { finite } from '../../xlsx/formula/coerce';
import { aggregate } from '../../xlsx/formula/functions/aggregate';
import { makeCriteria } from '../../xlsx/formula/functions/helpers';
import { ERR, fail, type Scalar } from '../../xlsx/formula/values';
import type { FunctionInputs, Grid } from './excel-functions-args';
import type { VbaWireValue } from './wire';

export function conditional(
	name: 'SumIf' | 'SumIfs' | 'CountIf' | 'CountIfs',
	args: readonly VbaWireValue[],
	input: FunctionInputs,
): VbaWireValue {
	const ranges: Grid[] = [];
	const criteria: VbaWireValue[] = [];
	let target: Grid | undefined;
	if (name === 'SumIfs') target = input.range(args[0]!);
	// Excel ignores an unpaired trailing condition range. SUMIF alone
	// resizes its sum_range from the top-left cell to the test range.
	for (let i = target ? 1 : 0; i + 1 < args.length; i += 2) {
		const grid = input.range(args[i]!);
		const first = target ?? ranges[0];
		if (first && (first.rows !== grid.rows || first.cols !== grid.cols)) fail(ERR.VALUE);
		ranges.push(grid);
		criteria.push(args[i + 1]!);
	}
	const first = ranges[0]!;
	if (name === 'SumIf') target = args[2] ? input.range(args[2], first) : first;
	return input.lift(criteria, (keys) => {
		const tests = keys.map((key) => {
			if (typeof key === 'string' && key.length > 255) fail(ERR.VALUE);
			return makeCriteria(key);
		});
		let count = 0;
		const values: Scalar[] = [];
		for (let i = 0; i < first.cells.length; i++) {
			if (!tests.every((test, k) => test(ranges[k]!.cells[i]!))) continue;
			count++;
			if (target) values.push(target.cells[i]!);
		}
		return target ? finite(aggregate(9, values)) : count;
	});
}
