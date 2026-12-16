// The calc engine: the public API (full and incremental recalculation, invalidation, ad hoc
// evaluation) over the recalculation core in engine-core.ts.
import { type CellRange, cellKey } from '../address';
import { changeAreas } from './change-areas';
import { getCell } from '../cells';
import type { Cell, CellValue, Workbook } from '../model';
import { type FormulaAst, FormulaError } from './ast';
import { withDateSystem } from './date-serial';
import { GraphPreparation, type PreparedFormulas } from './engine-prepare';
import { EngineStructure } from './engine-structure';
import type { CalcEngine, CalcEngineOptions, CalculationStop, CellPosition } from './engine-types';
import { rangeHas, sameRange } from './engine-util';
import { evaluateNode } from './evaluator';
import { analyze, type FormulaNode } from './graph';
import { PassCache } from './pass-cache';
import { implicitIntersection, toMatrix } from './references';
import { CalculationStopped } from './recalc-limits';
import { clearFootprint, isSpilledCell } from './spill';
import {
	type Area,
	ERR,
	ErrorSignal,
	LambdaValue,
	RefValue,
	type Value,
	withFormulaBudget,
} from './values';

export {
	type CalcEngine,
	type CalcEngineOptions,
	type CalcExternalProviders,
	type CalculationStop,
	CIRCULAR_REFERENCE_WARNING,
	type CellPosition,
	type CopilotPromptPart,
	type CopilotProvider,
	type CopilotRequest,
	type CubeHandle,
	type CubeKpiProperty,
	type CubeMemberHandle,
	type CubeMemberResult,
	type CubeProvider,
	type CubeSetHandle,
	type CubeSetOptions,
	type CubeSetResult,
	type CubeSortOrder,
	type CubeValueArg,
	type DetectLanguageProvider,
	type ImageProvider,
	type ImageRequest,
	type ImageSizing,
	type RtdProvider,
	type StockHistoryBar,
	type StockHistoryInterval,
	type StockHistoryProperty,
	type StockHistoryProvider,
	type StockHistoryRequest,
	type TranslateProvider,
	type WebserviceProvider,
} from './engine-types';

/** Entries a read scope keeps before starting over (relative ranges never repeat). */
const MAX_SCOPE_ENTRIES = 4096;

class Engine extends EngineStructure implements CalcEngine {
	private preparation: GraphPreparation | undefined;
	/** The prepared formulas the first recalculation checks (see `trustsStoredValues`). */
	private prepared: PreparedFormulas | undefined;
	/** Stored spills released when the graph was built: their readers must recalculate. */
	private released: Area[] = [];
	stopped: CalculationStop | undefined;

	// ---- the graph ----

	prepare(timeRemaining?: () => number): boolean {
		if (this.built || this.needsFull) return true;
		this.preparation ??= this.startPreparation();
		if (!this.preparation.run(timeRemaining)) return false;
		this.finishPreparation(this.preparation);
		return true;
	}

	discardPreparation(): void {
		this.anythingChanged();
		if (!this.fresh || this.needsFull) return;
		this.preparation = undefined;
		this.prepared = undefined;
		this.structuralSeeds.clear();
		this.nodes.clear();
		this.footprints.clear();
		this.volatileSet.clear();
		this.filterDependentSet.clear();
		this.graphChanged();
		this.built = false;
	}

	/** Completes the graph, continuing a preparation that is under way. */
	protected build(): void {
		const preparation = this.preparation ?? this.startPreparation();
		preparation.run();
		this.finishPreparation(preparation);
	}

	private startPreparation(): GraphPreparation {
		this.nodes.clear();
		this.footprints.clear();
		this.volatileSet.clear();
		this.filterDependentSet.clear();
		this.footprintIndex = undefined;
		this.prepared = undefined;
		return new GraphPreparation(this.workbook, (s, row, col, cell) =>
			this.createNode(s, row, col, cell, true),
		);
	}

	private finishPreparation(preparation: GraphPreparation): void {
		this.preparation = undefined;
		this.built = true;
		this.adoptStoredSpills(preparation.spills);
		this.graphChanged();
		this.reverseIndex = preparation.reverse;
		this.prepared = preparation.formulas;
	}

	/**
	 * Takes the spills a file stored as their anchors' last footprints, so that overwriting an
	 * anchor or shrinking its result clears the cells it covered before it was ever evaluated here.
	 * Cells marked for an anchor that holds no formula able to spill are released.
	 */
	private adoptStoredSpills(spills: ReadonlyMap<number, ReadonlyMap<number, CellRange>>): void {
		for (const [s, anchors] of spills)
			for (const [key, range] of anchors) {
				const node = this.nodes.get(s)?.get(key);
				if (node && !node.legacy && !node.arrayRange) {
					if (!node.spill && !node.blockedSpill) {
						node.spill = range;
						this.footprints.add(node);
					}
					continue;
				}
				const sheet = this.workbook.sheets[s];
				if (!sheet) continue;
				clearFootprint(sheet, range, range.start.row, range.start.col);
				this.released.push({ sheet: s, range });
			}
	}

	// ---- recalculation ----

	recalculateAll(): void {
		this.begin();
		this.changeLog.reset(this.valueGeneration);
		this.fresh = false;
		this.prepared = undefined;
		if (this.needsFull) this.releaseAllSpills();
		if (!this.built || this.needsFull) this.build();
		this.needsFull = false;
		this.released = [];
		this.structuralSeeds.clear();
		this.cycles = new Set();
		this.runWithin(new Set(this.allNodes()), true);
	}

	recalculateFrom(changes: CellPosition[]): void {
		try {
			this.recalculateChanges(changes);
		} catch (error) {
			// Values may have changed where the log did not reach: callers keep nothing.
			this.anythingChanged();
			throw error;
		}
	}

	private recalculateChanges(changes: CellPosition[]): void {
		this.begin();
		const seeds = new Set<FormulaNode>();
		if (this.fresh && !this.needsFull) {
			// The first recalculation after opening: like Excel, trust the values the file stored and
			// compute only what the change reaches plus formulas saved without a value. A workbook
			// whose formulas may spill is calculated in full, since spill ranges are only known once
			// their anchors have been evaluated. The changed cells themselves are evaluated below.
			this.fresh = false;
			if (!this.built) this.build();
			if (!this.trustsStoredValues(changes, seeds)) {
				this.recalculateAll();
				return;
			}
		} else if (!this.built || this.needsFull) {
			this.recalculateAll();
			return;
		}
		const changed: Area[] = this.released;
		this.released = [];
		const written: CellPosition[] = [];
		let structural = false;
		for (const change of changes) {
			const sheet = this.workbook.sheets[change.sheet];
			if (!sheet) continue;
			const { row, col } = change;
			const cell = getCell(sheet, row, col);
			if (isSpilledCell(cell) && this.claimedBySpill(change.sheet, cell, row, col))
				delete (cell as { spillAnchor?: unknown }).spillAnchor;
			const existing = this.nodes.get(change.sheet)?.get(cellKey(row, col));
			const formula = cell?.formula;
			const changedKind =
				!!existing &&
				(existing.formula !== formula ||
					!sameRange(existing.arrayRange, cell?.arrayRange) ||
					!!existing.legacy !== (!!cell?.legacyFormula && !cell.arrayRange));
			if (existing && changedKind) {
				if (this.reverseIndex) this.reverseIndex.removeNode(existing);
				if (this.columnIndex) this.columnIndex.removeNode(existing);
				this.removeNode(existing, changed);
				structural = true;
			}
			if (formula && (!existing || changedKind)) {
				const created = this.createNode(change.sheet, row, col, cell as Cell, false);
				if (this.reverseIndex) this.reverseIndex.addNode(created);
				if (this.columnIndex) this.columnIndex.addNode(created);
				seeds.add(created);
				structural = true;
			} else if (existing && formula) seeds.add(existing);
			written.push(change);
			// A spill or array result overwritten here reruns its anchor; most workbooks have none.
			if (!this.footprints.size) continue;
			const anchors: FormulaNode[] = [];
			this.footprintsBy().dependents(
				change.sheet,
				{ start: { row, col }, end: { row, col } },
				anchors,
			);
			for (const anchor of anchors) {
				const fp = anchor.spill ?? anchor.blockedSpill;
				if (fp && rangeHas(fp, row, col) && !(anchor.row === row && anchor.col === col)) {
					seeds.add(anchor);
				}
			}
		}
		if (structural) this.fullOrder = undefined;
		this.takeStructuralSeeds(seeds);
		const reverse = this.reverse();
		// Formulas reading any changed cell: one query per rectangle of them, not per cell.
		for (const area of [...changed, ...changeAreas(written)]) {
			this.changeLog.note(this.valueGeneration, area.sheet, area.range);
			reverse.dependents(area.sheet, area.range, seeds);
		}
		for (const node of this.volatiles()) seeds.add(node);
		this.runWithin(seeds, false);
	}

	recalculateFilterDependents(sheet?: number): void {
		this.begin();
		// What filtering hides is not a value change, but its readers are not tracked here.
		this.changeLog.reset(this.valueGeneration);
		const seeds = new Set<FormulaNode>();
		if (this.fresh && !this.needsFull) {
			this.fresh = false;
			if (!this.built) this.build();
			if (!this.trustsStoredValues([], seeds)) {
				this.recalculateAll();
				return;
			}
		} else if (!this.built || this.needsFull) {
			this.recalculateAll();
			return;
		}
		this.takeStructuralSeeds(seeds);
		for (const node of this.volatiles()) seeds.add(node);
		if (this.filterDependentSet.size) {
			for (const node of this.filterDependentSet) {
				if (
					sheet === undefined ||
					node.sheet === sheet ||
					node.deps.some((d) => d.sheet === sheet) ||
					node.dynamicDeps.some((d) => d.sheet === sheet)
				) {
					seeds.add(node);
				}
			}
		}
		if (!seeds.size && !this.released.length) return;
		const changed = this.released;
		this.released = [];
		if (changed.length) {
			const reverse = this.reverse();
			for (const area of changed) reverse.dependents(area.sheet, area.range, seeds);
		}
		if (seeds.size) this.runWithin(seeds, false);
	}

	private begin(): void {
		this.valueGeneration++;
		this.stopped = undefined;
		this.limits.begin();
	}

	/**
	 * Runs a recalculation within its limits. One that stops leaves the formulas it did not reach
	 * as they were, so the next recalculation starts over and computes all of them.
	 */
	private runWithin(seeds: Set<FormulaNode>, everything: boolean): void {
		try {
			this.run(seeds, everything);
		} catch (e) {
			if (!(e instanceof CalculationStopped)) throw e;
			this.stopped = e.reason;
			this.needsFull = true;
		}
	}

	/**
	 * Whether the stored results can stand for a fresh graph. Dynamic-array formulas that already
	 * have an adopted stored spill and a non-null cached value stand just like legacy formulas;
	 * dynamic-array anchors without a stored spill (or with null cached value) that are not
	 * overwritten by `changes` require a full recalculation.
	 */
	protected trustsStoredValues(changes: CellPosition[], missing: Set<FormulaNode>): boolean {
		const prepared = this.prepared;
		this.prepared = undefined;
		if (!prepared || this.workbook.fullCalcOnLoad) return false;
		const current = (node: FormulaNode): boolean =>
			this.nodes.get(node.sheet)?.get(cellKey(node.row, node.col)) === node;
		const dynamic = prepared.dynamic.filter(current);
		if (dynamic.length) {
			let changed: Map<number, Set<number>> | undefined;
			for (const node of dynamic) {
				const cell = this.workbook.sheets[node.sheet]?.rows.get(node.row)?.get(node.col);
				if (node.spill && cell && cell.value !== null) continue;
				if (!changed) {
					changed = new Map<number, Set<number>>();
					for (const c of changes) {
						let keys = changed.get(c.sheet);
						if (!keys) changed.set(c.sheet, (keys = new Set()));
						keys.add(cellKey(c.row, c.col));
					}
				}
				if (!changed.get(node.sheet)?.has(cellKey(node.row, node.col))) return false;
			}
		}
		for (const node of prepared.unvalued) {
			const cell = this.workbook.sheets[node.sheet]?.rows.get(node.row)?.get(node.col);
			if (current(node) && cell && cell.value === null) missing.add(node);
		}
		return true;
	}

	/**
	 * Whether a spilled cell is still part of its anchor's live spill, so a change reported for it
	 * is a user overwrite. A cell whose anchor is blocked (or gone) keeps its marker: it was
	 * restored by undo or is a stale value the anchor may claim again.
	 */
	protected claimedBySpill(
		sheet: number,
		cell: { spillAnchor: { row: number; col: number } },
		row: number,
		col: number,
	): boolean {
		const anchor = this.nodes.get(sheet)?.get(cellKey(cell.spillAnchor.row, cell.spillAnchor.col));
		return !!anchor?.spill && rangeHas(anchor.spill, row, col);
	}

	invalidate(): void {
		this.anythingChanged();
		this.structuralSeeds.clear();
		this.releaseAllSpills();
		this.preparation = undefined;
		this.prepared = undefined;
		this.nodes.clear();
		this.footprints.clear();
		this.volatileSet.clear();
		this.filterDependentSet.clear();
		this.graphChanged();
		this.built = false;
		this.needsFull = true;
	}

	// ---- ad hoc evaluation ----

	protected evaluateAdHoc(formula: string, at: CellPosition): Value {
		const ast = this.parse(formula);
		if (ast instanceof FormulaError) return ERR.NAME;
		const frame = this.frameFor(at.sheet, at.row, at.col, ast);
		return withDateSystem(this.workbook.date1904, () =>
			withFormulaBudget(() => {
				try {
					return evaluateNode(ast, frame);
				} catch (e) {
					if (e instanceof ErrorSignal) return e.value;
					return ERR.VALUE;
				}
			}),
		);
	}

	evaluate(formula: string, at: CellPosition): CellValue {
		const value = this.evaluateAdHoc(formula, at);
		const frame = this.frameFor(at.sheet, at.row, at.col, undefined);
		const scalar = implicitIntersection(value, frame);
		return typeof scalar === 'number' && !Number.isFinite(scalar) ? ERR.NUM : scalar;
	}

	readScope(): (formula: string, at: CellPosition) => CellValue {
		const cache = new PassCache({ active: () => true, cycleReads: () => this.cycleReads });
		let generation = this.valueGeneration;
		return (formula, at) => {
			if (generation !== this.valueGeneration || cache.size() > MAX_SCOPE_ENTRIES) {
				cache.clear();
				generation = this.valueGeneration;
			}
			// Inside a recalculation the pass's own cache applies.
			if (this.pending) return this.evaluate(formula, at);
			const outer = this.scopeCache;
			this.scopeCache = cache;
			try {
				return this.evaluate(formula, at);
			} finally {
				this.scopeCache = outer;
			}
		};
	}

	evaluateArray(formula: string, at: CellPosition): CellValue[][] {
		const value = this.evaluateAdHoc(formula, at);
		if (value instanceof LambdaValue) return [[ERR.CALC]];
		try {
			return toMatrix(this, value)
				.block()
				.data.map((row) => [...row]);
		} catch (e) {
			if (e instanceof ErrorSignal) return [[e.value]];
			throw e;
		}
	}

	precedents(at: CellPosition): { sheet: number; range: CellRange }[] {
		const sheet = this.workbook.sheets[at.sheet];
		const formula = sheet ? getCell(sheet, at.row, at.col)?.formula : undefined;
		if (!formula) return [];
		const parsed = this.parse(formula);
		if (parsed instanceof FormulaError) return [];
		try {
			const { deps, dynamicDeps } = analyze(parsed, this, at.sheet, at.row, at.col);
			const out = [...deps, ...dynamicDeps].map(({ sheet, range }) => ({ sheet, range }));
			const dynamicTargets = this.resolveDynamicRefTargets(parsed, at);
			if (dynamicTargets.length) out.push(...dynamicTargets);
			return out;
		} catch {
			return [];
		}
	}

	private resolveDynamicRefTargets(
		ast: FormulaAst,
		at: CellPosition,
	): { sheet: number; range: CellRange }[] {
		const calls: FormulaAst[] = [];
		const walk = (node: FormulaAst): void => {
			switch (node.type) {
				case 'unary':
				case 'percent':
					walk(node.operand);
					break;
				case 'binary':
					walk(node.left);
					walk(node.right);
					break;
				case 'call':
					for (const arg of node.args) walk(arg);
					if (node.name === 'OFFSET' || node.name === 'INDIRECT') calls.push(node);
					break;
				case 'invoke':
					walk(node.callee);
					for (const arg of node.args) walk(arg);
					break;
			}
		};
		walk(ast);
		if (!calls.length) return [];
		const out: { sheet: number; range: CellRange }[] = [];
		const frame = this.frameFor(at.sheet, at.row, at.col, ast);
		withDateSystem(this.workbook.date1904, () =>
			withFormulaBudget(() => {
				for (const call of calls) {
					try {
						const value = evaluateNode(call, frame);
						if (value instanceof RefValue) {
							for (const area of value.areas) out.push({ sheet: area.sheet, range: area.range });
						}
					} catch {
						// Ignore dynamic reference calls that error at audit time.
					}
				}
			}),
		);
		return out;
	}

	circularCells(): CellPosition[] {
		return [...this.cycles].map(({ sheet, row, col }) => ({ sheet, row, col }));
	}
}

/** Creates a calculation engine bound to a workbook. */
export function createCalcEngine(workbook: Workbook, options: CalcEngineOptions = {}): CalcEngine {
	return new Engine(workbook, options);
}

/** Match the engine's initial cache policy without evaluating a formula or invoking a provider. */
export function needsStoredResult(workbook: Workbook) {
	const host = new Engine(workbook, {});
	return (formula: string, sheet: number, row: number, col: number): boolean => {
		const parsed = host.parse(formula);
		return parsed instanceof FormulaError || analyze(parsed, host, sheet, row, col).unsupported;
	};
}
