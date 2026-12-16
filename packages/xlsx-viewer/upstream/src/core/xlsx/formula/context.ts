import type { CellRange } from '../address';
import type { DefinedName, Table, Workbook } from '../model';
import type { FormulaAst, FormulaError } from './ast';
import type { CalcExternalProviders } from './providers';
import type { TextRule } from './text-compare';
import type { Matrix, RefValue, Scalar, Scope, Value } from './values';

/** What the evaluator needs from its environment; the calc engine implements it. */
export interface EvalHost {
	readonly workbook: Workbook;
	/** A cell's value, computing a pending formula first. */
	readCell(sheet: number, row: number, col: number): Scalar;
	/** Visits stored cells with a non-null value inside a range, in row-major order. */
	forEachStored(
		sheet: number,
		range: CellRange,
		visit: (value: Scalar, row: number, col: number) => void,
	): void;
	/**
	 * The values of a range as a matrix, cached for the rest of a recalculation (criteria ranges
	 * that many formulas read). Optional: callers fall back to `readCell`.
	 */
	readBlock?(sheet: number, range: CellRange): Matrix;
	/**
	 * `compute()`, reused for the rest of a recalculation by calls with the same `key`. Optional:
	 * callers fall back to computing.
	 */
	memoized?(key: string, compute: () => Value): Value;
	/**
	 * The first (or, with `reverse`, last) position of `vector` holding `lookup`, or -1, from an
	 * index shared by the searches of a recalculation; undefined when the caller should scan.
	 */
	findExact?(
		vector: string,
		length: number,
		read: (index: number) => Scalar,
		lookup: Scalar,
		reverse: boolean,
		rule: TextRule,
	): number | undefined;
	/** One past the last stored row and column of a sheet. */
	bounds(sheet: number): { rows: number; cols: number };
	/** The spill range anchored at a cell, if it currently spills. */
	spillRange(sheet: number, row: number, col: number): CellRange | undefined;
	/** The formula text of a cell, if it has one. */
	cellFormula(sheet: number, row: number, col: number): string | undefined;
	/** Parses with caching. */
	parse(formula: string): FormulaAst | FormulaError;
	/** Optional pass-cached lookup for defined names (`null` when cache is inactive). */
	lookupDefinedName?(
		name: string,
		sheet: number,
		explicitSheet: boolean,
	): DefinedName | undefined | null;
	/** Optional pass-cached lookup for tables by name (`null` when cache is inactive). */
	lookupTable?(name: string): { table: Table; sheet: number } | undefined | null;
	/** Optional pass-cached lookup for sheet index by name (`-2` when cache is inactive). */
	lookupSheetIndex?(name: string): number;
	now(): Date;
	random(): number;
	/** Host-supplied external function providers, if configured on `CalcEngineOptions`. */
	readonly providers?: CalcExternalProviders | undefined;
	waitForFunction?(ready: Promise<void>): void;
}

/** Work shared by every frame of one formula evaluation (names are evaluated once per caller). */
export interface EvalState {
	/** Finished defined-name results, keyed by name, sheet and the calling cell. */
	readonly names: Map<string, Value>;
	/** Names being evaluated right now (a name that reaches itself is an error). */
	readonly active: Set<string>;
	/** Defined-name evaluations left before the formula gives up. */
	work: number;
	/** How many volatile name evaluations have finished (a changed count marks a volatile caller). */
	volatileHits: number;
}

/** One evaluation: where the formula lives and which LET / LAMBDA variables are in scope. */
export interface Frame {
	readonly host: EvalHost;
	readonly sheet: number;
	readonly row: number;
	readonly col: number;
	readonly scope: Scope | undefined;
	/** Defined-name nesting depth (guards against names that refer to themselves). */
	readonly depth: number;
	/** The root node, for Excel's final-result rounding of additions and subtractions. */
	readonly root?: FormulaAst | undefined;
	/**
	 * Pre-dynamic-array (legacy) evaluation: a multi-cell reference used where one value is
	 * expected (an operator operand, a `value` parameter, the final result) is reduced by implicit
	 * intersection. Arguments of `any` (array) parameters are evaluated without it, as in Excel.
	 */
	readonly legacy?: boolean;
	/** Defined-name memo and work budget, created on the first name reference. */
	readonly state?: EvalState | undefined;
}

/** A lazily evaluated argument (IF, IFERROR, CHOOSE, LET, LAMBDA, ...). */
export interface LazyArg {
	readonly node: FormulaAst;
	get(): Value;
}

/** What function implementations receive besides their arguments. */
export interface CallContext {
	readonly frame: Frame;
	readonly workbook: Workbook;
	readonly sheet: number;
	readonly row: number;
	readonly col: number;
	readonly date1904: boolean;
	/** Whether the caller left this slot empty, as opposed to passing a blank worksheet cell. */
	isArgumentOmitted(index: number): boolean;
	/** A dense matrix of a value (refs are read cell by cell). Throws `#VALUE!` for unions. */
	toMatrix(value: Value): Matrix;
	/** A single value by implicit intersection. */
	toScalar(value: Value): Scalar;
	/**
	 * Visits the values of an argument: refs sparsely (stored cells only), arrays fully, and
	 * a scalar argument once with `kind` `direct`.
	 */
	forEach(value: Value, visit: (value: Scalar, kind: 'direct' | 'ref' | 'array') => void): void;
	readCell(sheet: number, row: number, col: number): Scalar;
	/** Evaluates a node in this call's frame, optionally with extra variables. */
	evaluate(node: FormulaAst, scope?: Scope): Value;
	/** Calls a LAMBDA value. */
	callLambda(fn: Value, args: Value[]): Value;
	/** Resolves reference text (`A1`, `Sheet2!B2:C3`, a defined name) for INDIRECT. */
	parseReference(text: string): RefValue | undefined;
}
