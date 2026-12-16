import type { CallContext, LazyArg } from '../context';
import type { CalcExternalProviders } from '../providers';
import type { Scalar, Value } from '../values';
import type { ErrorCode } from '../../model';

/**
 * `value` parameters take one value: a multi-cell range or array lifts the call over its
 * elements (dynamic arrays); `any` parameters receive references and arrays unchanged.
 */
export type ParamKind = 'value' | 'any';

export interface FunctionSpec {
	name: string;
	category: string;
	syntax: string;
	description: string;
	minArgs: number;
	maxArgs: number;
	/** Error for an explicitly empty required slot; an empty referenced cell still coerces normally. */
	missingRequiredError?: ErrorCode;
	/** Defaults for explicitly omitted slots, before empty referenced cells lose their origin. */
	missingDefaults?: Readonly<
		Record<number, Scalar | ((args: readonly Value[], ctx: CallContext) => Scalar)>
	>;
	/** Per position; the last entry repeats. Defaults to every parameter `value`. */
	params?: readonly ParamKind[];
	/**
	 * Parameters (zero-based) that Excel's Analysis ToolPak heritage gives no range handling: a
	 * multi-cell reference there makes the whole call #VALUE! (no intersection, no spill), while a
	 * computed array (SEQUENCE, `A2#+0`, a constant) still lifts the call. Recorded in
	 * `__fixtures__/excel-date-spill-results.json`.
	 */
	scalarRefParams?: readonly number[];
	/** Recalculated on every recalculation (NOW, RAND, OFFSET, INDIRECT, ...). */
	volatile?: boolean;
	/** Host provider required to evaluate this function; without it the function acts as unsupported. */
	provider?: keyof CalcExternalProviders;
	fn?: (args: Value[], ctx: CallContext) => Value;
	/**
	 * The work one call costs of the formula's work budget when an array lifts the call over its
	 * elements (each element repeats a scan of the `any` arguments); charged per element.
	 */
	liftWork?: (args: readonly Value[], ctx: CallContext) => number;
	lazy?: (args: LazyArg[], ctx: CallContext) => Value;
}

/** Public catalog entry for an implemented function (function wizard, autocomplete). */
export interface FunctionInfo {
	name: string;
	category: string;
	syntax: string;
	description: string;
}

export const paramKind = (spec: FunctionSpec, index: number): ParamKind => {
	const params = spec.params;
	if (!params || params.length === 0) return 'value';
	return params[Math.min(index, params.length - 1)] ?? 'value';
};
