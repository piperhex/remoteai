// Evaluates a formula syntax tree to a value.
import type { DefinedName } from '../model';
import { externalNameTarget } from '../links/external-names';
import { externalLinksOf } from '../links/external-eval';
import { FormulaError, type FormulaAst, normalizeLocalName } from './ast';
import { callFunction } from './call';
import type { EvalHost, EvalState, Frame } from './context';
import { broadcast1, broadcast2, scalarBinary, scalarUnary } from './operators';
import {
	implicitIntersection,
	intersectOperator,
	rangeOperator,
	resolveRefNode,
	resolveStructured,
	sheetIndex,
	toMatrix,
	unionOperator,
} from './references';
import {
	chargeWork,
	err,
	ERR,
	ErrorSignal,
	isError,
	LambdaValue,
	OMITTED_PREFIX,
	Matrix,
	RefValue,
	type Scalar,
	type Scope,
	type Value,
} from './values';

const MAX_NAME_DEPTH = 32;
/** What one LAMBDA call costs of the formula's work budget (measured, in nanoseconds). */
const LAMBDA_CALL_WORK = 500;
/**
 * Nested LAMBDA invocations Excel evaluates before #NUM!: 4,095 for a plain recursion, 5,460 for a
 * tail call (measured, `__fixtures__/excel-lambda-recursion.json`). One limit for both, the lower
 * one, so a recursion ends the same way on a host with a deeper stack than the page's.
 */
export const MAX_LAMBDA_DEPTH = 4095;
let lambdaDepth = 0;
/** Uncached defined-name evaluations one formula may start before it gives up with `#NAME?`. */
const MAX_NAME_WORK = 100_000;
/** Names that read the clock, a random source or RTD are not memoized (they differ per reference). */
const VOLATILE_NAME = /\b(RAND|RANDBETWEEN|RANDARRAY|NOW|TODAY|OFFSET|INDIRECT|RTD)\s*\(/i;

/** Evaluates `node`; references stay references (the caller decides how to read them). */
export function evaluateNode(node: FormulaAst, frame: Frame): Value {
	switch (node.type) {
		case 'number':
		case 'string':
		case 'boolean':
			return node.value;
		case 'error':
			return err(node.code);
		case 'missing':
			return null;
		case 'array':
			return new Matrix(
				node.rows.map((row) =>
					row.map((item) => (typeof item === 'object' ? err(item.error) : item)),
				),
			);
		case 'ref':
			return resolveRefNode(node, frame);
		case 'name':
			return resolveName(node, frame);
		case 'structured':
			return resolveStructured(node.ref, frame);
		case 'unary': {
			if (node.op === '+') return evaluateNode(node.operand, frame);
			const value = evaluateNode(node.operand, frame);
			if (node.op === '@') return implicitIntersection(value, frame);
			return broadcast1(operand(value, frame), (x) => scalarUnary('-', x));
		}
		case 'percent':
			return broadcast1(operand(evaluateNode(node.operand, frame), frame), (x) =>
				scalarUnary('%', x),
			);
		case 'binary':
			return evaluateBinary(node, frame);
		case 'call':
			return callFunction(node, frame);
		case 'invoke': {
			if (node.callee.type === 'name' && node.callee.prefix?.book !== undefined) return ERR.REF;
			const callee = evaluateNode(node.callee, frame);
			const args = node.args.map((arg) => evaluateNode(arg, frame));
			return invokeLambda(callee, args, frame);
		}
	}
}

/** Dereferences an operand: one cell becomes its value, larger ranges a matrix. */
export function operand(value: Value, frame: Frame): Scalar | Matrix {
	if (value instanceof RefValue) {
		if (frame.legacy && !value.isCell()) return implicitIntersection(value, frame);
		if (value.isCell()) {
			const area = value.areas[0];
			return area
				? frame.host.readCell(area.sheet, area.range.start.row, area.range.start.col)
				: null;
		}
		try {
			return toMatrix(frame.host, value);
		} catch (e) {
			if (e instanceof ErrorSignal) return e.value;
			throw e;
		}
	}
	if (value instanceof LambdaValue) return ERR.CALC;
	return value;
}

type BinaryNode = Extract<FormulaAst, { type: 'binary' }>;

/** Evaluates a binary node, walking its left spine so long chains (1+1+...+1) do not recurse. */
function evaluateBinary(node: BinaryNode, frame: Frame): Value {
	const spine: BinaryNode[] = [];
	let leftmost: FormulaAst = node;
	while (leftmost.type === 'binary') {
		spine.push(leftmost);
		leftmost = leftmost.left;
	}
	let value = evaluateNode(leftmost, frame);
	for (let i = spine.length - 1; i >= 0; i--)
		value = applyBinary(spine[i] as BinaryNode, value, frame);
	return value;
}

function applyBinary(node: BinaryNode, left: Value, frame: Frame): Value {
	if (node.op === ':' || node.op === ' ' || node.op === ',') {
		if (isError(left)) return left;
		const right = evaluateNode(node.right, frame);
		if (isError(right)) return right;
		if (node.op === ':') return rangeOperator(left, right);
		if (node.op === ' ') return intersectOperator(left, right);
		return unionOperator(left, right);
	}
	const right = evaluateNode(node.right, frame);
	const snap = node === frame.root && (node.op === '+' || node.op === '-');
	return broadcast2(operand(left, frame), operand(right, frame), (a, b) =>
		scalarBinary(node.op, a, b, snap),
	);
}

/** The defined name visible from `sheet` (a sheet-local name wins over a global one). */
export function findDefinedName(
	host: EvalHost,
	name: string,
	sheet: number,
	explicitSheet: boolean,
): DefinedName | undefined {
	if (host.lookupDefinedName) {
		const cached = host.lookupDefinedName(name, sheet, explicitSheet);
		if (cached !== null) return cached;
	}
	const upper = name.toUpperCase();
	let global: DefinedName | undefined;
	for (const defined of host.workbook.definedNames) {
		if (defined.name.toUpperCase() !== upper) continue;
		if (defined.localSheet === sheet) return defined;
		if (defined.localSheet === undefined) global = defined;
	}
	return explicitSheet && !global ? undefined : global;
}

/** Evaluates a defined name's formula, or `undefined` when there is no such name. */
export function evaluateDefinedName(
	name: string,
	sheet: number,
	explicitSheet: boolean,
	frame: Frame,
): Value | undefined {
	const defined = findDefinedName(frame.host, name, sheet, explicitSheet);
	if (!defined) return undefined;
	if (frame.depth >= MAX_NAME_DEPTH) return ERR.NAME;
	const state: EvalState = frame.state ?? {
		names: new Map(),
		active: new Set(),
		work: MAX_NAME_WORK,
		volatileHits: 0,
	};
	const key = `${defined.localSheet ?? ''}|${defined.name.toUpperCase()}|${frame.sheet}|${frame.row}|${frame.col}`;
	const cached = state.names.get(key);
	if (cached !== undefined) return cached;
	if (state.active.has(key) || --state.work < 0) return ERR.NAME;
	const ast = frame.host.parse(defined.formula);
	if (ast instanceof FormulaError) return ERR.NAME;
	state.active.add(key);
	const hits = state.volatileHits;
	try {
		const value = evaluateNode(ast, {
			...frame,
			depth: frame.depth + 1,
			scope: undefined,
			root: undefined,
			state,
		});
		// A name that is volatile, or reads a volatile name, differs per reference: never memoized.
		if (VOLATILE_NAME.test(defined.formula) || state.volatileHits !== hits) state.volatileHits++;
		else state.names.set(key, value);
		return value;
	} finally {
		state.active.delete(key);
	}
}

function resolveName(node: Extract<FormulaAst, { type: 'name' }>, frame: Frame): Value {
	if (node.prefix?.book !== undefined) {
		const link = externalLinksOf(frame.host.workbook)[Number(node.prefix.book) - 1];
		const target = externalNameTarget(link, node.prefix, node.name);
		return target ? resolveRefNode({ type: 'ref', ...target }, frame) : ERR.REF;
	}
	if (!node.prefix) {
		const local = frame.scope?.get(normalizeLocalName(node.name));
		if (local !== undefined) return local;
	}
	let sheet = frame.sheet;
	if (node.prefix) {
		sheet = sheetIndex(frame.host, node.prefix.sheet);
		if (sheet < 0) return ERR.REF;
	}
	const value = evaluateDefinedName(node.name, sheet, node.prefix !== undefined, frame);
	if (value !== undefined) return value;
	if (!node.prefix) {
		const table = resolveStructured({ table: node.name, specials: [] }, frame);
		if (!(isError(table) && table.error === '#NAME?')) return table;
	}
	return ERR.NAME;
}

/** Calls a LAMBDA closure with already evaluated arguments. */
export function invokeLambda(callee: Value, args: Value[], frame: Frame): Value {
	if (isError(callee)) return callee;
	if (!(callee instanceof LambdaValue)) return ERR.VALUE;
	if (args.length > callee.params.length) return ERR.VALUE;
	chargeWork(LAMBDA_CALL_WORK);
	const scope = new Map<string, Value>(callee.scope ?? []);
	callee.params.forEach((param, i) => {
		scope.set(param, args[i] ?? null);
		// A parameter with no argument (or an empty slot) is "omitted" for ISOMITTED.
		if (args[i] === undefined || args[i] === null) scope.set(OMITTED_PREFIX + param, true);
	});
	if (lambdaDepth >= MAX_LAMBDA_DEPTH) return ERR.NUM;
	lambdaDepth++;
	try {
		return evaluateNode(callee.body, { ...frame, scope, root: undefined });
	} finally {
		lambdaDepth--;
	}
}

/** Extends a scope with one variable. */
export function extendScope(scope: Scope | undefined, name: string, value: Value): Scope {
	const next = new Map<string, Value>(scope ?? []);
	next.set(normalizeLocalName(name), value);
	return next;
}
