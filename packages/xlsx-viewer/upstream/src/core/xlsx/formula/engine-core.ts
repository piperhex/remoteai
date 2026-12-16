// The calc engine's recalculation core: ordering, cycles, spilling and per-formula evaluation.
import { cellKey, type CellRange, rangesIntersect } from '../address';
import type { Cell } from '../model';
import type { FormulaAst } from './ast';
import type { Frame } from './context';
import { withDateSystem } from './date-serial';
import { Deferred, EngineHost } from './engine-host';
import { formulaOrder } from './engine-order';
import { CIRCULAR_REFERENCE_WARNING } from './engine-types';
import { boundingBox, clean, finalize, rangeHas, sameRange } from './engine-util';
import { evaluateNode } from './evaluator';
import type { FormulaNode } from './graph';
import { ColumnIndex } from './graph-index';
import { implicitIntersection } from './references';
import { isSpilledCell, releaseSpilledCell } from './spill';
import { CalculationStopped, RecalcLimits } from './recalc-limits';
import { storeResult } from './store';
import { ERR, ErrorSignal, Matrix, type Scalar, withFormulaBudget, WorkCapReached } from './values';

const MAX_ROUNDS = 8;

/** The cells a result fills: an array formula its range, a spill its footprint, else one. */
const storedCells = (node: FormulaNode, result: Scalar | Matrix): number => {
	const range = node.arrayRange;
	if (range) return (range.end.row - range.start.row + 1) * (range.end.col - range.start.col + 1);
	return result instanceof Matrix ? result.rows * result.cols : 1;
};

/** How far a cell moved between two iteration passes; a change of kind or text is unbounded. */
function valueChange(before: unknown, after: unknown): number {
	if (typeof before === 'number' && typeof after === 'number') return Math.abs(after - before);
	return before === after ? 0 : Number.POSITIVE_INFINITY;
}

export abstract class EngineCore extends EngineHost {
	protected readonly limits = new RecalcLimits(this.options.timeLimitMs);

	protected releaseAllSpills(): void {
		for (const sheet of this.workbook.sheets) {
			for (const [row, cells] of [...sheet.rows]) {
				for (const [col, cell] of [...cells])
					if (isSpilledCell(cell)) releaseSpilledCell(sheet, row, col);
			}
		}
	}

	protected run(seeds: Set<FormulaNode>, everything: boolean): void {
		let current = seeds;
		for (let round = 0; round < MAX_ROUNDS && current.size; round++) {
			const dirty = everything && round === 0 ? current : this.closure(current);
			this.footprintChanges = [];
			this.evaluatedAt = new Map();
			this.evaluateSet(dirty, everything && round === 0);
			if (this.footprintChanges.length === 0) break;
			const next = new Set<FormulaNode>();
			const reverse = this.reverse();
			const found: FormulaNode[] = [];
			for (const area of this.footprintChanges) {
				found.length = 0;
				reverse.dependents(area.sheet, area.range, found);
				// A formula evaluated after the spill changed already read its new values.
				for (const node of found)
					if (!((this.evaluatedAt.get(node) ?? -1) > area.at)) next.add(node);
			}
			current = next;
		}
		if (this.cycles.size && !this.workbook.warnings.includes(CIRCULAR_REFERENCE_WARNING)) {
			this.workbook.warnings.push(CIRCULAR_REFERENCE_WARNING);
		}
	}

	/** Seeds plus every formula that (transitively) reads their cells or spill ranges. */
	protected closure(seeds: Set<FormulaNode>): Set<FormulaNode> {
		const out = new Set(seeds);
		const queue = [...seeds];
		const reverse = this.reverse();
		const found = new Set<FormulaNode>();
		const visitedBuckets = new Set<object>();
		while (queue.length) {
			const node = queue.pop() as FormulaNode;
			found.clear();
			reverse.dependents(
				node.sheet,
				{ start: { row: node.row, col: node.col }, end: { row: node.row, col: node.col } },
				found,
				visitedBuckets,
			);
			const fp = node.spill ?? node.arrayRange;
			if (fp) reverse.dependents(node.sheet, fp, found, visitedBuckets);
			for (const dep of found) {
				if (!out.has(dep)) {
					out.add(dep);
					queue.push(dep);
				}
			}
		}
		return out;
	}

	protected evaluateSet(dirty: Set<FormulaNode>, full: boolean): void {
		if (!dirty.size) return;
		this.boundsCache.clear();
		this.passCache.clear();
		if (!full && dirty.size === 1) {
			const first = dirty.values().next().value as FormulaNode;
			const fp = first.spill ?? first.arrayRange;
			let selfCyclic = false;
			for (const dep of first.deps) {
				if (dep.sheet !== first.sheet) continue;
				if (rangeHas(dep.range, first.row, first.col) || (fp && rangesIntersect(dep.range, fp))) {
					selfCyclic = true;
					break;
				}
			}
			this.pending = new Set(dirty);
			this.dynamicCycleHits = new Set();
			try {
				if (selfCyclic) {
					const iterate = this.workbook.iterate;
					if (iterate) this.iterateGroup([first], iterate);
					else this.markCycle(first);
				} else {
					this.computeFrom(first);
				}
			} finally {
				this.pending = undefined;
				this.passCache.clear();
			}
			return;
		}
		const cachedOrder = this.fullOrder;
		if (!full && cachedOrder) {
			const components = this.orderedDirtyComponents(dirty, cachedOrder);
			if (components) {
				this.pending = new Set(dirty);
				this.dynamicCycleHits = new Set();
				try {
					for (let i = 0; i < components.length; i++) {
						const component = components[i]!;
						const first = component.nodes[0] as FormulaNode;
						if (component.cyclic) {
							const iterate = this.workbook.iterate;
							if (iterate) this.iterateGroup(component.nodes, iterate);
							else for (const node of component.nodes) this.markCycle(node);
						} else if (this.pending.has(first)) {
							this.computeFrom(first);
						}
					}
				} finally {
					this.pending = undefined;
					this.passCache.clear();
				}
				return;
			}
		}
		// For small incremental recalculations when the full ColumnIndex is not built, index only
		// the dirty nodes instead of scanning and sorting every formula in the workbook.
		const columns =
			full || this.columnIndex || dirty.size >= 256 ? this.columns() : new ColumnIndex(dirty);
		const footprints = this.footprints.size ? this.footprintsBy() : undefined;
		const succCache = new Map<FormulaNode, FormulaNode[]>();
		const successors = (node: FormulaNode): FormulaNode[] => {
			let out = succCache.get(node);
			if (out) return out;
			const found: FormulaNode[] = [];
			const anchors = footprints ? new Set<FormulaNode>() : undefined;
			for (const dep of node.deps) {
				columns.nodesIn(dep, found);
				if (footprints && anchors) footprints.dependents(dep.sheet, dep.range, anchors);
			}
			// A blocked spill does not cover its footprint; only live spills and CSE ranges do.
			if (anchors)
				for (const anchor of anchors) if (anchor.spill ?? anchor.arrayRange) found.push(anchor);
			out = found.length ? [...new Set(found)].filter((n) => dirty.has(n)) : [];
			succCache.set(node, out);
			return out;
		};
		const order = (full && this.fullOrder) || formulaOrder(dirty, successors);
		if (full) this.fullOrder = order;
		this.pending = new Set(dirty);
		this.dynamicCycleHits = new Set();
		try {
			for (const component of order.components) {
				const first = component.nodes[0] as FormulaNode;
				if (component.cyclic) {
					const iterate = this.workbook.iterate;
					if (iterate) this.iterateGroup(component.nodes, iterate);
					else for (const node of component.nodes) this.markCycle(node);
				} else if (this.pending.has(first)) {
					this.computeFrom(first);
				}
			}
		} finally {
			this.pending = undefined;
			this.passCache.clear();
		}
	}

	/**
	 * Orders a dirty subset directly from a valid cached `fullOrder`, skipping Tarjan SCC and
	 * `ColumnIndex` work completely while preserving cyclic component grouping.
	 */
	private orderedDirtyComponents(
		dirty: Set<FormulaNode>,
		order: {
			components: { nodes: FormulaNode[]; cyclic: boolean }[];
			ranks: Map<FormulaNode, number>;
		},
	): { nodes: FormulaNode[]; cyclic: boolean }[] | undefined {
		const { components, ranks } = order;
		if (dirty.size * 4 >= components.length) {
			// Verify every dirty node is covered by the cached order, then scan components linearly.
			for (const node of dirty) {
				if (!ranks.has(node)) return undefined;
			}
			const out: { nodes: FormulaNode[]; cyclic: boolean }[] = [];
			for (let i = 0; i < components.length; i++) {
				const comp = components[i]!;
				if (comp.nodes.length === 1) {
					if (dirty.has(comp.nodes[0]!)) out.push(comp);
				} else if (comp.nodes.some((n) => dirty.has(n))) {
					out.push(comp);
				}
			}
			return out;
		}
		const rankList: number[] = [];
		for (const node of dirty) {
			const rank = ranks.get(node);
			if (rank === undefined) return undefined;
			rankList.push(rank);
		}
		rankList.sort((a, b) => a - b);
		const out: { nodes: FormulaNode[]; cyclic: boolean }[] = [];
		let prev = -1;
		for (let i = 0; i < rankList.length; i++) {
			const rank = rankList[i]!;
			if (rank === prev) continue;
			prev = rank;
			out.push(components[rank]!);
		}
		return out;
	}

	/**
	 * Computes a formula at the top level. Formulas it reads on demand nest inside it; past a depth
	 * limit they unwind with `Deferred` and are computed here first (an explicit stack), so long
	 * INDIRECT chains need no deep recursion. A node needed again while it waits is in a loop.
	 */
	protected computeFrom(root: FormulaNode): void {
		const stack = [root];
		const waiting = new Set(stack);
		while (stack.length) {
			const node = stack[stack.length - 1] as FormulaNode;
			if (!this.pending?.has(node)) {
				waiting.delete(stack.pop() as FormulaNode);
				continue;
			}
			try {
				this.compute(node);
			} catch (e) {
				if (!(e instanceof Deferred)) throw e;
				if (!waiting.has(e.node)) {
					stack.push(e.node);
					waiting.add(e.node);
					continue;
				}
				// Every formula from the needed one up to the top waits on the next: a circular reference.
				for (;;) {
					const member = stack.pop() as FormulaNode;
					waiting.delete(member);
					this.markCycle(member);
					if (member === e.node) break;
				}
			}
		}
	}

	/**
	 * Iterative calculation of a circular group (`calcPr iterate`): every member is recomputed in
	 * turn, reading the others' values from the previous step, until the largest change is within
	 * `delta` or `count` passes have run. The group starts from the values the cells hold.
	 */
	protected iterateGroup(nodes: FormulaNode[], limits: { count: number; delta: number }): void {
		for (const node of nodes) this.pending?.delete(node);
		const cellOf = (node: FormulaNode) =>
			this.workbook.sheets[node.sheet]?.rows.get(node.row)?.get(node.col);
		this.iterating = true;
		try {
			for (let pass = 0; pass < limits.count; pass++) {
				let change = 0;
				for (const node of nodes) {
					const before = cellOf(node)?.value ?? null;
					this.compute(node);
					const after = cellOf(node)?.value ?? null;
					change = Math.max(change, valueChange(before, after));
				}
				if (change <= limits.delta) break;
			}
		} finally {
			this.iterating = false;
		}
	}

	protected markCycle(node: FormulaNode): void {
		// A formula still pending was never read, so nothing cached holds its old value.
		if (!this.pending?.delete(node)) this.passCache.clear();
		this.cycles.add(node);
		const cell = this.workbook.sheets[node.sheet]?.rows.get(node.row)?.get(node.col);
		if (cell && !node.keepCached) this.store(node, cell, 0);
	}

	protected compute(node: FormulaNode): void {
		// Also between formulas computed while another reads them, so none can outlast the limit.
		this.limits.tick();
		this.pending?.delete(node);
		const cell = this.workbook.sheets[node.sheet]?.rows.get(node.row)?.get(node.col);
		if (!cell || cell.formula !== node.formula || node.keepCached) return;
		this.inProgress.add(node);
		let result: Scalar | Matrix;
		try {
			result = this.evaluateFormula(node);
		} catch (e) {
			// Unwound to compute something it reads first: it is retried, so it is pending again.
			if (e instanceof Deferred) this.pending?.add(node);
			throw e;
		} finally {
			this.inProgress.delete(node);
		}
		if (this.dynamicCycleHits.has(node)) {
			this.cycles.add(node);
			result = 0;
		}
		this.evaluatedAt.set(node, ++this.evaluations);
		this.store(node, cell, result);
	}

	protected store(node: FormulaNode, cell: Cell, result: Scalar | Matrix): void {
		const sheet = this.workbook.sheets[node.sheet];
		if (!sheet) return;
		this.limits.store(result, storedCells(node, result));
		const before = node.spill;
		const blockedBefore = node.blockedSpill;
		storeResult(sheet, node, cell, result, (anchor, r, c) => {
			const other = this.nodes.get(node.sheet)?.get(cellKey(anchor.row, anchor.col));
			return !!other && other !== node && !!other.spill && rangeHas(other.spill, r, c);
		});
		if (!sameRange(before, node.spill) || !sameRange(blockedBefore, node.blockedSpill)) {
			this.updateOrder(node, before, blockedBefore);
			this.footprintIndex = undefined;
			this.passCache.clear();
		}
		if (this.changeLog.wants(this.valueGeneration)) this.noteStored(node, before);
		if (node.spill || node.blockedSpill || node.arrayRange) this.footprints.add(node);
		else this.footprints.delete(node);
		if (!sameRange(before, node.spill)) {
			const ranges = [before, node.spill].filter((r): r is CellRange => r !== undefined);
			this.footprintChanges.push({
				sheet: node.sheet,
				range: boundingBox(ranges),
				at: this.evaluations,
			});
			const bounds = this.boundsCache.get(node.sheet);
			if (bounds && node.spill) {
				bounds.rows = Math.max(bounds.rows, node.spill.end.row + 1);
				bounds.cols = Math.max(bounds.cols, node.spill.end.col + 1);
			}
		}
	}

	/** Logs the cells a stored result may have changed: its cell or array, old and new spill. */
	private noteStored(node: FormulaNode, before: CellRange | undefined): void {
		const { row, col } = node;
		let reach: CellRange = node.arrayRange ?? { start: { row, col }, end: { row, col } };
		if (before || node.spill)
			reach = boundingBox([reach, before, node.spill].filter((r) => r !== undefined));
		this.changeLog.note(this.valueGeneration, node.sheet, reach);
	}

	/** New spill edges may reuse the order only when every reader already follows its anchor. */
	protected updateOrder(
		node: FormulaNode,
		before: CellRange | undefined,
		blockedBefore: CellRange | undefined,
	): void {
		const order = this.fullOrder;
		if (!order) return;
		if (before || blockedBefore || !node.spill || node.blockedSpill) {
			this.fullOrder = undefined;
			return;
		}
		const rank = order.ranks.get(node);
		if (rank === undefined) {
			this.fullOrder = undefined;
			return;
		}
		const readers = new Set<FormulaNode>();
		this.reverse().dependents(node.sheet, node.spill, readers);
		for (const reader of readers) {
			if ((order.ranks.get(reader) ?? -1) <= rank) {
				this.fullOrder = undefined;
				return;
			}
		}
	}

	protected frameFor(
		sheet: number,
		row: number,
		col: number,
		root: FormulaAst | undefined,
		legacy = false,
	): Frame {
		return { host: this, sheet, row, col, scope: undefined, depth: 0, root, legacy };
	}

	protected evaluateFormula(node: FormulaNode): Scalar | Matrix {
		if (node.stale) this.refreshAst(node);
		if (!node.ast) return node.parseError ?? ERR.NAME;
		const ast = node.ast;
		const frame = this.frameFor(node.sheet, node.row, node.col, ast, node.legacy);
		return withDateSystem(this.workbook.date1904, () =>
			withFormulaBudget(() => {
				try {
					const value = evaluateNode(ast, frame);
					return node.legacy ? clean(implicitIntersection(value, frame)) : finalize(value, this);
				} catch (e) {
					if (e instanceof Deferred || e instanceof CalculationStopped) throw e;
					if (e instanceof WorkCapReached) throw new CalculationStopped('work');
					if (e instanceof ErrorSignal) return e.value;
					// A formula nested past the stack shows #NUM! instead of escaping the recalculation.
					if (e instanceof RangeError) return ERR.NUM;
					return ERR.VALUE;
				}
			}, this.options.workCap),
		);
	}
}
