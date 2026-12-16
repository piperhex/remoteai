// The calc engine's view of the workbook: formula nodes, cell reads that compute pending
// formulas on demand, and the dependency indexes.
import { cellKey, type CellRange, normalizeRange } from '../address';
import { forEachCellInRange } from '../cells';
import type { Cell, Workbook } from '../model';
import { FormulaError, type FormulaAst } from './ast';
import type { EvalHost } from './context';
import type { CalcEngineOptions, CalcExternalProviders } from './engine-types';
import type { FormulaOrder } from './engine-order';
import { analyze, type FormulaNode } from './graph';
import { AreaIndex, ColumnIndex, ReverseIndex } from './graph-index';
import { type ChangedArea, ChangeLog } from './change-log';
import { ParseCache } from './parse-cache';
import { PassCache } from './pass-cache';
import { sheetBounds } from './sheet-scan';
import type { TextRule } from './text-compare';
import { clearFootprint, isSpilledCell } from './spill';
import { type Area, err, Matrix, type Scalar, type Value } from './values';

/**
 * Thrown to unwind evaluation when formulas computed on demand nest too deeply (a long chain of
 * INDIRECT or OFFSET reads); the engine computes `node` first and then retries, so chains of
 * any length evaluate without growing the call stack.
 */
export class Deferred {
	constructor(readonly node: FormulaNode) {}
}

/** How many formulas may be computed inside one another before the work is deferred. */
const MAX_NESTED_COMPUTE = 40;

export abstract class EngineHost implements EvalHost {
	protected readonly nodes = new Map<number, Map<number, FormulaNode>>();
	protected readonly footprints = new Set<FormulaNode>();
	protected readonly parsed = new ParseCache();
	protected readonly boundsCache = new Map<number, { rows: number; cols: number }>();
	protected readonly inProgress = new Set<FormulaNode>();
	protected cycles = new Set<FormulaNode>();
	protected dynamicCycleHits = new Set<FormulaNode>();
	/** Set while a circular group is iterated: reads of a formula in progress see its stored value. */
	protected iterating = false;
	protected pending: Set<FormulaNode> | undefined;
	protected columnIndex: ColumnIndex | undefined;
	protected reverseIndex: ReverseIndex | undefined;
	protected footprintIndex: AreaIndex<FormulaNode> | undefined;
	protected readonly volatileSet = new Set<FormulaNode>();
	protected readonly filterDependentSet = new Set<FormulaNode>();
	protected fullOrder: FormulaOrder | undefined;
	protected readonly passCache = new PassCache({
		// Iteration keeps changing what a read returns, so nothing is kept while it runs.
		active: () => !!this.pending && !this.iterating,
		cycleReads: () => this.cycleReads,
	});
	/**
	 * Read scope caches (see `CalcEngine.readScope`) keep what ad hoc formulas read until this
	 * changes: it moves whenever stored values may have changed.
	 */
	protected valueGeneration = 0;
	/** The areas recalculations changed, by value generation (see `changedSince`). */
	protected readonly changeLog = new ChangeLog();
	/** The cache of the read scope evaluating now, outside a recalculation. */
	protected scopeCache: PassCache | undefined;
	/** Counts reads that hit a formula still being evaluated (a circular reference). */
	protected cycleReads = 0;
	protected computeDepth = 0;
	/** Spill footprints that changed this round, with the evaluation count when they did. */
	protected footprintChanges: (Area & { at: number })[] = [];
	/** When each formula was last evaluated in this round (an increasing count). */
	protected evaluatedAt = new Map<FormulaNode, number>();
	protected evaluations = 0;
	protected built = false;
	protected needsFull = false;
	/** No recalculation has run since the workbook was opened: stored values may stand. */
	protected fresh = true;

	constructor(
		readonly workbook: Workbook,
		protected readonly options: CalcEngineOptions,
	) {}

	// ---- EvalHost ----

	readCell(sheet: number, row: number, col: number): Scalar {
		const cell = this.workbook.sheets[sheet]?.rows.get(row)?.get(col);
		if (!cell) return null;
		if (!this.pending || (!cell.formula && !isSpilledCell(cell))) return cell.value;
		this.ensureComputed(sheet, row, col, cell);
		if (this.dynamicCycleHit) {
			this.dynamicCycleHit = false;
			return 0;
		}
		return this.workbook.sheets[sheet]?.rows.get(row)?.get(col)?.value ?? null;
	}

	protected dynamicCycleHit = false;

	protected ensureComputed(sheet: number, row: number, col: number, cell: Cell): void {
		const pending = this.pending;
		if (!pending) return;
		if (isSpilledCell(cell)) {
			const anchor = this.nodes
				.get(sheet)
				?.get(cellKey(cell.spillAnchor.row, cell.spillAnchor.col));
			if (anchor && pending.has(anchor)) this.computeNested(anchor);
			// The anchor is about to replace this value, so what was read here must not be kept.
			else if (anchor && this.inProgress.has(anchor)) this.cycleReads++;
		}
		if (!cell.formula) return;
		const node = this.nodes.get(sheet)?.get(cellKey(row, col));
		if (!node) return;
		if (this.inProgress.has(node)) {
			if (this.iterating) return;
			this.dynamicCycleHits.add(node);
			this.dynamicCycleHit = true;
			this.cycleReads++;
			return;
		}
		if (pending.has(node)) this.computeNested(node);
	}

	/** Computes a pending formula read by the one being evaluated, deferring when nested deeply. */
	protected computeNested(node: FormulaNode): void {
		if (this.computeDepth >= MAX_NESTED_COMPUTE) throw new Deferred(node);
		this.computeDepth++;
		try {
			this.compute(node);
		} finally {
			this.computeDepth--;
		}
	}

	/**
	 * A range's values, cached until the evaluation pass ends or a spill changes shape. Pending
	 * formulas inside are computed while reading, so later readers (SUMIF over the same column
	 * in thousands of cells) reuse the matrix instead of reading every cell again.
	 */
	readBlock(sheet: number, range: CellRange): Matrix {
		const { start, end } = range;
		const cache = this.readCache();
		return cache.remember(
			cache.blocks,
			`${sheet}:${start.row}:${start.col}:${end.row}:${end.col}`,
			() =>
				Matrix.build(end.row - start.row + 1, end.col - start.col + 1, (r, c) =>
					this.readCell(sheet, start.row + r, start.col + c),
				),
		);
	}

	memoized(key: string, compute: () => Value): Value {
		const cache = this.readCache();
		return cache.remember(cache.results, key, compute);
	}

	findExact(
		vector: string,
		length: number,
		read: (index: number) => Scalar,
		lookup: Scalar,
		reverse: boolean,
		rule: TextRule,
	): number | undefined {
		return this.readCache().findExact(vector, length, read, lookup, reverse, rule);
	}

	/** The pass's cache during a recalculation, else the read scope's (if one is evaluating). */
	private readCache(): PassCache {
		return this.pending ? this.passCache : (this.scopeCache ?? this.passCache);
	}

	lookupDefinedName(
		name: string,
		sheet: number,
		explicitSheet: boolean,
	): import('../model').DefinedName | undefined | null {
		if (!this.pending && !this.scopeCache) return null;
		return this.readCache().lookupDefinedName(this.workbook, name, sheet, explicitSheet);
	}

	lookupTable(name: string): { table: import('../model').Table; sheet: number } | undefined | null {
		if (!this.pending && !this.scopeCache) return null;
		return this.readCache().lookupTable(this.workbook, name);
	}

	lookupSheetIndex(name: string): number {
		if (!this.pending && !this.scopeCache) return -2;
		return this.readCache().lookupSheetIndex(this.workbook, name);
	}

	forEachStored(
		sheet: number,
		range: CellRange,
		visit: (value: Scalar, row: number, col: number) => void,
	): void {
		const ws = this.workbook.sheets[sheet];
		if (!ws) return;
		const pending = this.pending;
		forEachCellInRange(ws, range, (cell, row, col) => {
			let value: Scalar;
			if (pending && (cell.formula !== undefined || isSpilledCell(cell))) {
				this.ensureComputed(sheet, row, col, cell);
				if (this.dynamicCycleHit) {
					this.dynamicCycleHit = false;
					value = 0;
				} else {
					value = ws.rows.get(row)?.get(col)?.value ?? null;
				}
			} else {
				value = cell.value;
			}
			if (value !== null) visit(value, row, col);
		});
	}

	bounds(sheet: number): { rows: number; cols: number } {
		let cached = this.boundsCache.get(sheet);
		if (!cached) {
			const ws = this.workbook.sheets[sheet];
			cached = ws ? sheetBounds(ws) : { rows: 0, cols: 0 };
			this.boundsCache.set(sheet, cached);
		}
		return cached;
	}

	spillRange(sheet: number, row: number, col: number): CellRange | undefined {
		const node = this.nodes.get(sheet)?.get(cellKey(row, col));
		if (!node) return undefined;
		if (this.pending?.has(node)) this.computeNested(node);
		return node.spill ? normalizeRange(node.spill) : undefined;
	}

	cellFormula(sheet: number, row: number, col: number): string | undefined {
		return this.workbook.sheets[sheet]?.rows.get(row)?.get(col)?.formula;
	}

	parse(formula: string): FormulaAst | FormulaError {
		return this.parsed.parse(formula);
	}

	now(): Date {
		return this.options.now ? this.options.now() : new Date();
	}

	random(): number {
		return this.options.random ? this.options.random() : Math.random();
	}

	get providers(): CalcExternalProviders | undefined {
		return this.options.providers;
	}

	waitForFunction(ready: Promise<void>): void {
		if (this.pending) this.options.waitForFunction?.(ready);
		else {
			// What was read around code still loading must not outlive this evaluation.
			this.scopeCache?.clear();
			this.options.waitForAdHocFunction?.(ready);
		}
	}

	generation(): number {
		return this.valueGeneration;
	}

	changedSince(generation: number): ChangedArea[] | undefined {
		return this.changeLog.since(generation);
	}

	/** Anything may have changed: read scopes and every cache that keeps values start over. */
	protected anythingChanged(): void {
		this.valueGeneration++;
		this.changeLog.reset(this.valueGeneration);
	}

	// ---- graph ----

	protected createNode(
		sheet: number,
		row: number,
		col: number,
		cell: Cell,
		initial: boolean,
	): FormulaNode {
		const formula = cell.formula ?? '';
		const parsed = this.parse(formula);
		const node: FormulaNode = {
			sheet,
			row,
			col,
			formula,
			ast: parsed instanceof FormulaError ? undefined : parsed,
			deps: [],
			dynamicDeps: [],
			volatile: false,
			unsupported: false,
			keepCached: false,
		};
		if (parsed instanceof FormulaError && parsed.code) node.parseError = err(parsed.code);
		if (cell.arrayRange) {
			node.arrayRange = normalizeRange(cell.arrayRange);
			this.footprints.add(node);
			this.footprintIndex = undefined;
		} else if (cell.legacyFormula) node.legacy = true;
		if (node.ast) Object.assign(node, analyze(node.ast, this, sheet, row, col));
		if (node.volatile) this.volatileSet.add(node);
		if (node.filterDependent) this.filterDependentSet.add(node);
		node.keepCached = initial && (!node.ast || node.unsupported) && cell.value !== null;
		let map = this.nodes.get(sheet);
		if (!map) this.nodes.set(sheet, (map = new Map()));
		map.set(cellKey(row, col), node);
		return node;
	}

	/** Parses a node's text again after a structural edit rewrote it (see `FormulaNode.stale`). */
	protected refreshAst(node: FormulaNode): void {
		const parsed = this.parse(node.formula);
		delete node.stale;
		delete node.parseError;
		node.ast = parsed instanceof FormulaError ? undefined : parsed;
		if (parsed instanceof FormulaError && parsed.code) node.parseError = err(parsed.code);
	}

	protected removeNode(node: FormulaNode, changed: Area[]): void {
		const sheet = this.workbook.sheets[node.sheet];
		if (node.spill && sheet) {
			clearFootprint(sheet, node.spill, node.row, node.col);
			changed.push({ sheet: node.sheet, range: node.spill });
		}
		this.nodes.get(node.sheet)?.delete(cellKey(node.row, node.col));
		this.volatileSet.delete(node);
		this.filterDependentSet.delete(node);
		if (this.footprints.delete(node)) this.footprintIndex = undefined;
	}

	protected graphChanged(): void {
		this.fullOrder = undefined;
		this.columnIndex = undefined;
		this.reverseIndex = undefined;
		this.footprintIndex = undefined;
	}

	/** Formulas by the area their spill or CSE array covers (spatial lookup for every read). */
	protected footprintsBy(): AreaIndex<FormulaNode> {
		let index = this.footprintIndex;
		if (!index) {
			index = new AreaIndex<FormulaNode>();
			for (const node of this.footprints) {
				const fp = node.spill ?? node.blockedSpill ?? node.arrayRange;
				if (fp) index.add({ sheet: node.sheet, range: fp }, node);
			}
			this.footprintIndex = index;
		}
		return index;
	}

	protected allNodes(): FormulaNode[] {
		const out: FormulaNode[] = [];
		for (const map of this.nodes.values()) for (const node of map.values()) out.push(node);
		return out;
	}

	protected volatiles(): Iterable<FormulaNode> {
		return this.volatileSet;
	}

	protected columns(): ColumnIndex {
		return (this.columnIndex ??= new ColumnIndex(this.allNodes()));
	}

	protected reverse(): ReverseIndex {
		return (this.reverseIndex ??= new ReverseIndex(this.allNodes()));
	}

	/** Evaluates a pending formula node now (defined by the engine). */
	protected abstract compute(node: FormulaNode): void;
}
