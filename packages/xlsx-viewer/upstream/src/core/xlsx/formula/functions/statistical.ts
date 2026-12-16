import { FORECAST_ETS_FUNCTIONS } from './forecast-ets';
import { REGRESSION_FUNCTIONS } from './regression';
import { HYPOTHESIS_TESTS } from './hypothesis-tests';
import { ERR, fail, type Value } from '../values';
import type { CallContext } from '../context';
import { aggregateMatchingCells, criteriaLiftWork, criteriaPairs, liftCriteria } from './criteria';
import { collectNumbers, num, spec, streamNumbers, withLiftWork } from './helpers';
import { STATISTICAL_MORE } from './statistical-more';
import * as S from './stats-core';
import type { FunctionSpec } from './types';
import { STATISTICAL_SPREAD } from './statistical-spread';
import { COUNT_FUNCTIONS } from './statistical-count';

const C = 'Statistical';

function streamExtreme(ctx: CallContext, args: Value[], max: boolean, includeAll: boolean): number {
	let best = max ? -Infinity : Infinity;
	let hasNum = false;
	streamNumbers(
		ctx,
		args,
		(v) => {
			if (!hasNum || (max ? v > best : v < best)) best = v;
			hasNum = true;
		},
		includeAll ? { includeAll: true } : undefined,
	);
	return hasNum ? best : 0;
}

export const STATISTICAL_FUNCTIONS: FunctionSpec[] = [
	...REGRESSION_FUNCTIONS,
	...FORECAST_ETS_FUNCTIONS,
	...HYPOTHESIS_TESTS,
	...STATISTICAL_SPREAD,
	...STATISTICAL_MORE,
	...COUNT_FUNCTIONS,
	spec(
		'AVERAGEA',
		C,
		'AVERAGEA(value1, [value2], ...)',
		'The mean counting text as 0 and logicals.',
		1,
		255,
		(args, ctx) => {
			let total = 0;
			let largest = 0;
			let n = 0;
			streamNumbers(
				ctx,
				args,
				(v) => {
					total += v;
					const abs = Math.abs(v);
					if (abs > largest) largest = abs;
					n++;
				},
				{ includeAll: true },
			);
			if (n === 0) fail(ERR.DIV0);
			const snapped = total !== 0 && Math.abs(total) <= largest * 1e-15 ? 0 : total;
			return snapped / n;
		},
		['any'],
	),
	withLiftWork(
		criteriaLiftWork,
		spec(
			'AVERAGEIF',
			C,
			'AVERAGEIF(range, criteria, [average_range])',
			'The mean of the cells that meet a criterion.',
			2,
			3,
			(args, ctx) =>
				aggregateMatchingCells(
					ctx,
					[{ range: args[0] ?? null, criteria: args[1] ?? null }],
					args[2] ?? undefined,
					false,
					'average',
				),
			['any', 'value', 'any'],
		),
	),
	spec(
		'AVERAGEIFS',
		C,
		'AVERAGEIFS(average_range, criteria_range1, criteria1, ...)',
		'The mean of the cells that meet several criteria.',
		3,
		255,
		(args, ctx) =>
			liftCriteria(ctx, criteriaPairs(args, 1), (pairs) =>
				aggregateMatchingCells(ctx, pairs, args[0] ?? null, true, 'average'),
			),
		['any'],
	),
	spec(
		'MAX',
		C,
		'MAX(number1, [number2], ...)',
		'The largest value.',
		1,
		255,
		(args, ctx) => streamExtreme(ctx, args, true, false),
		['any'],
	),
	spec(
		'MIN',
		C,
		'MIN(number1, [number2], ...)',
		'The smallest value.',
		1,
		255,
		(args, ctx) => streamExtreme(ctx, args, false, false),
		['any'],
	),
	spec(
		'MAXA',
		C,
		'MAXA(value1, [value2], ...)',
		'The largest value counting logicals and text.',
		1,
		255,
		(args, ctx) => streamExtreme(ctx, args, true, true),
		['any'],
	),
	spec(
		'MINA',
		C,
		'MINA(value1, [value2], ...)',
		'The smallest value counting logicals and text.',
		1,
		255,
		(args, ctx) => streamExtreme(ctx, args, false, true),
		['any'],
	),
	spec(
		'MAXIFS',
		C,
		'MAXIFS(max_range, criteria_range1, criteria1, ...)',
		'The largest value meeting criteria.',
		3,
		255,
		(args, ctx) =>
			liftCriteria(ctx, criteriaPairs(args, 1), (pairs) =>
				aggregateMatchingCells(ctx, pairs, args[0] ?? null, true, 'max'),
			),
		['any'],
	),
	spec(
		'MINIFS',
		C,
		'MINIFS(min_range, criteria_range1, criteria1, ...)',
		'The smallest value meeting criteria.',
		3,
		255,
		(args, ctx) =>
			liftCriteria(ctx, criteriaPairs(args, 1), (pairs) =>
				aggregateMatchingCells(ctx, pairs, args[0] ?? null, true, 'min'),
			),
		['any'],
	),
	spec(
		'MEDIAN',
		C,
		'MEDIAN(number1, [number2], ...)',
		'The median.',
		1,
		255,
		(args, ctx) => S.median(collectNumbers(ctx, args)),
		['any'],
	),
	spec(
		'MODE',
		C,
		'MODE(number1, [number2], ...)',
		'The most frequent value.',
		1,
		255,
		(args, ctx) => S.modes(collectNumbers(ctx, args))[0] ?? fail(ERR.NA),
		['any'],
	),
	spec(
		'MODE.SNGL',
		C,
		'MODE.SNGL(number1, [number2], ...)',
		'The most frequent value.',
		1,
		255,
		(args, ctx) => S.modes(collectNumbers(ctx, args))[0] ?? fail(ERR.NA),
		['any'],
	),
	spec(
		'LARGE',
		C,
		'LARGE(array, k)',
		'The k-th largest value.',
		2,
		2,
		(args, ctx) => S.kth(collectNumbers(ctx, [args[0] ?? null]), num(args[1]), true),
		['any', 'value'],
	),
	spec(
		'SMALL',
		C,
		'SMALL(array, k)',
		'The k-th smallest value.',
		2,
		2,
		(args, ctx) => S.kth(collectNumbers(ctx, [args[0] ?? null]), num(args[1]), false),
		['any', 'value'],
	),
	...(['RANK', 'RANK.EQ', 'RANK.AVG'] as const).map((name) =>
		spec(
			name,
			C,
			`${name}(number, ref, [order])`,
			'The rank of a number in a list.',
			2,
			3,
			(args, ctx) => {
				const x = num(args[0]);
				const values = collectNumbers(ctx, [args[1] ?? null]);
				const ascending = args.length > 2 && num(args[2]) !== 0;
				return S.rank(values, x, ascending, name === 'RANK.AVG');
			},
			['value', 'any', 'value'],
		),
	),
];
