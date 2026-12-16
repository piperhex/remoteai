// Static dependency extraction: which areas each formula reads (graph-index.ts indexes them).
import { type CellRange, MAX_COL, MAX_ROW } from '../address';
import { externalLinksOf, externalSheetCache } from '../links/external-eval';
import { externalNameTarget } from '../links/external-names';
import type { CellError } from '../model';
import { FormulaError, type FormulaAst } from './ast';
import type { EvalHost } from './context';
import { findDefinedName } from './evaluator';
import { getFunction } from './functions/registry';
import { prefixSheets, resolveStructured, specRange } from './references';
import { type Area, RefValue } from './values';

/** A formula cell known to the engine. */
export interface FormulaNode {
	sheet: number;
	row: number;
	col: number;
	formula: string;
	ast: FormulaAst | undefined;
	/** Static precedents: evaluation order and cycle detection follow these. */
	deps: Area[];
	/**
	 * Areas read only through reference arguments (OFFSET's base, INDEX's array, ROW's
	 * reference) or spanned by `:` between computed references. They only drive incremental
	 * recalculation: the cells actually read are computed on demand, so `=OFFSET(B2,-1,0)+1` in
	 * B2 is not a circular reference (a real loop is still found while evaluating).
	 */
	dynamicDeps: Area[];
	volatile: boolean;
	/** Uses SUBTOTAL or AGGREGATE, which depend on filtered/hidden rows. */
	filterDependent?: boolean;
	/** Uses an unsupported function or an external value absent from the package. */
	unsupported: boolean;
	/** Keep the value loaded from the file (unsupported or unparsable formulas). */
	keepCached: boolean;
	/** CSE array formula range. */
	arrayRange?: CellRange;
	/** Pre-dynamic-array semantics (implicit intersection, no spilling); see `Cell.legacyFormula`. */
	legacy?: boolean;
	/** Current dynamic-array spill footprint (anchor included). */
	spill?: CellRange;
	/** Where the formula would spill if it were not blocked. */
	blockedSpill?: CellRange;
	/** The error shown for a formula that cannot be parsed for a reason other than syntax. */
	parseError?: CellError;
	/**
	 * `formula` was rewritten by a structural edit that moved its references along with their
	 * cells: `deps` already follow, and `ast` is parsed again from the new text when evaluated.
	 */
	stale?: boolean;
}

interface DepContext {
	host: EvalHost;
	sheet: number;
	row: number;
	col: number;
	deps: Area[];
	dynamicDeps: Area[];
	/** Inside a reference argument whose cells are not read as a whole. */
	dynamic: number;
	volatile: boolean;
	filterDependent: boolean;
	unsupported: boolean;
	depth: number;
}

/**
 * Functions whose leading reference argument is not read as a whole: OFFSET and INDEX pick
 * cells from it, ROW / COLUMN / ROWS / COLUMNS / AREAS / ISREF only look at its shape.
 */
const REFERENCE_ARGUMENT = new Set([
	'OFFSET',
	'INDEX',
	'ROW',
	'COLUMN',
	'ROWS',
	'COLUMNS',
	'AREAS',
	'ISREF',
]);

const push = (c: DepContext, area: Area): void => {
	(c.dynamic > 0 ? c.dynamicDeps : c.deps).push(area);
};

/**
 * An argument the evaluator reads past its literal range, as the area it reads: SUMIF and
 * AVERAGEIF resize a short sum_range from its top-left cell to the criteria range's shape
 * (functions/criteria.ts shapedMatrices), LOOKUP reads result_vector at the position matched in
 * lookup_vector (functions/lookup.ts lookup). `areas[i]` holds what argument i registered.
 */
function resizedArea(name: string, areas: readonly (Area[] | undefined)[]): Area | undefined {
	const one = (i: number): Area | undefined => (areas[i]?.length === 1 ? areas[i]?.[0] : undefined);
	const size = (a: Area) => ({
		rows: a.range.end.row - a.range.start.row + 1,
		cols: a.range.end.col - a.range.start.col + 1,
	});
	const read = (from: Area, rows: number, cols: number): Area | undefined => {
		const own = size(from);
		if (rows <= own.rows && cols <= own.cols) return undefined;
		const { row, col } = from.range.start;
		return {
			sheet: from.sheet,
			range: {
				start: { row, col },
				end: {
					row: Math.min(MAX_ROW, row + Math.max(rows, own.rows) - 1),
					col: Math.min(MAX_COL, col + Math.max(cols, own.cols) - 1),
				},
			},
		};
	};
	if (name === 'SUMIF' || name === 'AVERAGEIF') {
		const range = one(0);
		const sum = one(2);
		if (!range || !sum) return undefined;
		const { rows, cols } = size(range);
		return read(sum, rows, cols);
	}
	if (name === 'LOOKUP') {
		const keys = one(1);
		const result = one(2);
		if (!keys || !result) return undefined;
		const k = size(keys);
		const n = k.cols === 1 ? k.rows : k.cols;
		return size(result).cols === 1 ? read(result, n, 1) : read(result, 1, n);
	}
	return undefined;
}

/** The bounding box, per sheet, of areas (what `:` between computed references can span). */
function spans(areas: readonly Area[]): Area[] {
	const boxes = new Map<number, Area>();
	for (const { sheet, range } of areas) {
		const box = boxes.get(sheet);
		if (!box) {
			boxes.set(sheet, { sheet, range: { start: { ...range.start }, end: { ...range.end } } });
			continue;
		}
		box.range.start.row = Math.min(box.range.start.row, range.start.row);
		box.range.start.col = Math.min(box.range.start.col, range.start.col);
		box.range.end.row = Math.max(box.range.end.row, range.end.row);
		box.range.end.col = Math.max(box.range.end.col, range.end.col);
	}
	return [...boxes.values()];
}

function visit(node: FormulaAst, c: DepContext): void {
	switch (node.type) {
		case 'ref': {
			if (!node.ref) return;
			if (node.prefix?.book !== undefined) {
				// Keep the saved formula result until the user supplies the linked workbook.
				if (!externalSheetCache(c.host.workbook, node.prefix)) c.unsupported = true;
				return;
			}
			const sheets = prefixSheets(c.host, node.prefix, c.sheet);
			if (!sheets) return;
			const range = specRange(node.ref);
			const target = node.spill ? { start: range.start, end: { ...range.start } } : range;
			for (const sheet of sheets) push(c, { sheet, range: target });
			return;
		}
		case 'name': {
			if (node.prefix?.book !== undefined) {
				const link = externalLinksOf(c.host.workbook)[Number(node.prefix.book) - 1];
				const target = externalNameTarget(link, node.prefix, node.name);
				if (!target || !externalSheetCache(c.host.workbook, target.prefix)) c.unsupported = true;
				return;
			}
			let sheet = c.sheet;
			if (node.prefix) {
				const sheets = prefixSheets(c.host, node.prefix, c.sheet);
				const first = sheets?.[0];
				if (first === undefined) return;
				sheet = first;
			}
			const defined = findDefinedName(c.host, node.name, sheet, node.prefix !== undefined);
			if (defined) {
				if (c.depth > 16) return;
				const ast = c.host.parse(defined.formula);
				if (ast instanceof FormulaError) return;
				c.depth++;
				visit(ast, c);
				c.depth--;
				return;
			}
			addStructured({ table: node.name, specials: [] }, c);
			return;
		}
		case 'structured':
			addStructured(node.ref, c);
			return;
		case 'unary':
		case 'percent':
			visit(node.operand, c);
			return;
		case 'binary':
			visitBinary(node, c);
			return;
		case 'call': {
			const spec = getFunction(node.name);
			const configured = !spec?.provider || c.host.providers?.[spec.provider] !== undefined;
			if (spec?.volatile && configured) c.volatile = true;
			if (node.name === 'SUBTOTAL' || node.name === 'AGGREGATE') c.filterDependent = true;
			if ((!spec || !configured) && !isLocalOrDefined(node.rawName, c)) c.unsupported = true;
			const reference = spec !== undefined && REFERENCE_ARGUMENT.has(node.name);
			const areas: (Area[] | undefined)[] = [];
			node.args.forEach((arg, i) => {
				if (reference && i === 0) {
					c.dynamic++;
					visit(arg, c);
					c.dynamic--;
				} else if (c.dynamic === 0 && (arg.type === 'ref' || arg.type === 'structured')) {
					const start = c.deps.length;
					visit(arg, c);
					areas[i] = c.deps.slice(start);
				} else visit(arg, c);
			});
			// Only the matched part of the resized area is read: a dynamic precedent drives
			// incremental recalculation without adding a static cycle (see FormulaNode.dynamicDeps).
			const resized = spec ? resizedArea(node.name, areas) : undefined;
			if (resized) c.dynamicDeps.push(resized);
			return;
		}
		case 'invoke':
			if (node.callee.type === 'name' && node.callee.prefix?.book !== undefined)
				c.unsupported = true;
			visit(node.callee, c);
			for (const arg of node.args) visit(arg, c);
			return;
		default:
			return;
	}
}

/**
 * A binary chain, walking the left spine so long chains (1+1+...+1) do not recurse per term.
 * `A1:B5` depends on the whole box; `:` between computed references (names, INDEX, CHOOSE,
 * OFFSET...) depends dynamically on the box of everything its operands mention.
 */
function visitBinary(node: Extract<FormulaAst, { type: 'binary' }>, c: DepContext): void {
	const spine: Extract<FormulaAst, { type: 'binary' }>[] = [];
	let leftmost: FormulaAst = node;
	while (leftmost.type === 'binary') {
		spine.push(leftmost);
		leftmost = leftmost.left;
	}
	const staticStart = c.deps.length;
	const dynamicStart = c.dynamicDeps.length;
	visit(leftmost, c);
	for (let i = spine.length - 1; i >= 0; i--) {
		const op = spine[i] as (typeof spine)[number];
		visit(op.right, c);
		if (op.op !== ':') continue;
		if (op.left.type === 'ref' && op.right.type === 'ref') {
			const list = c.dynamic > 0 ? c.dynamicDeps : c.deps;
			const l = list[list.length - 2];
			const r = list[list.length - 1];
			if (l && r && l.sheet === r.sheet) push(c, spans([l, r])[0] as Area);
			continue;
		}
		const mentioned = [...c.deps.slice(staticStart), ...c.dynamicDeps.slice(dynamicStart)];
		c.dynamicDeps.push(...spans(mentioned));
	}
}

function isLocalOrDefined(name: string, c: DepContext): boolean {
	// LET / LAMBDA variables are not known statically; treat any defined name as a possible lambda.
	return findDefinedName(c.host, name, c.sheet, false) !== undefined || /^_xlpm\./i.test(name);
}

function addStructured(ref: Parameters<typeof resolveStructured>[0], c: DepContext): void {
	const value = resolveStructured(ref, {
		host: c.host,
		sheet: c.sheet,
		row: c.row,
		col: c.col,
		scope: undefined,
		depth: 0,
	});
	if (value instanceof RefValue) for (const area of value.areas) push(c, area);
}

/** Static precedents of a formula plus whether it is volatile or uses unknown functions. */
export function analyze(
	ast: FormulaAst,
	host: EvalHost,
	sheet: number,
	row: number,
	col: number,
): {
	deps: Area[];
	dynamicDeps: Area[];
	volatile: boolean;
	filterDependent: boolean;
	unsupported: boolean;
} {
	const c: DepContext = {
		host,
		sheet,
		row,
		col,
		deps: [],
		dynamicDeps: [],
		dynamic: 0,
		volatile: false,
		filterDependent: false,
		unsupported: false,
		depth: 0,
	};
	visit(ast, c);
	return {
		deps: c.deps,
		dynamicDeps: c.dynamicDeps,
		volatile: c.volatile,
		filterDependent: c.filterDependent,
		unsupported: c.unsupported,
	};
}
