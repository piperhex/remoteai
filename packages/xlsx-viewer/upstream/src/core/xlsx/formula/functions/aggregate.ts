import { ERR, fail, isError, type Scalar } from '../values';
import * as S from './stats-core';

const numbersOf = (values: Scalar[]): number[] =>
	values.filter((v): v is number => typeof v === 'number');

/** The aggregations behind SUBTOTAL (1-11) and AGGREGATE (1-19). */
export function aggregate(code: number, values: Scalar[], k?: number): number {
	// COUNT and COUNTA count around errors; every other aggregation propagates the first one.
	if (code === 2) return numbersOf(values).length;
	if (code === 3) return values.filter((v) => v !== null).length;
	for (const v of values) if (isError(v)) fail(v);
	const nums = numbersOf(values);
	switch (code) {
		case 1:
			return S.mean(nums);
		case 4:
			return S.extreme(nums, true);
		case 5:
			return S.extreme(nums, false);
		case 6:
			return nums.length ? nums.reduce((a, b) => a * b, 1) : 0;
		case 7:
			return S.stdev(nums, true);
		case 8:
			return S.stdev(nums, false);
		case 9:
			return S.sum(nums);
		case 10:
			return S.variance(nums, true);
		case 11:
			return S.variance(nums, false);
		case 12:
			return S.median(nums);
		case 13:
			return S.modes(nums)[0] as number;
		case 14:
			return S.kth(nums, k ?? 1, true);
		case 15:
			return S.kth(nums, k ?? 1, false);
		case 16:
			return S.percentileInc(nums, k ?? 0);
		case 17:
			return S.quartile(nums, k ?? 0, false);
		case 18:
			return S.percentileExc(nums, k ?? 0);
		case 19:
			return S.quartile(nums, k ?? 0, true);
		default:
			return fail(ERR.VALUE);
	}
}
