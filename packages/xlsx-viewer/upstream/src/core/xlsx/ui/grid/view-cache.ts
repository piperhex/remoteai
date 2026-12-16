// Cached core cell views of the shown sheet, with the sheet's conditional-format evaluator. The
// cache is dropped after every model change, except the conditional-format statistics of formats
// no recalculated value reached; a blank, unstyled cell is answered without calling the core
// (most of a sheet is empty).
import {
	cellKey,
	cellView,
	createConditionalFormatEvaluator,
	getCell,
	hasSparklineAt,
	pivotTableAt,
	type CellView,
	type ConditionalFormatEvaluator,
	type EditSession,
	type Workbook,
	type Worksheet,
} from '../../index';
import { ConditionalStatsCache } from '../../layout/cf-stats-cache';
import { SheetOverlayIndex } from '../../layout/sheet-overlay-index';
import { tableStyles } from '../../layout/table-style';
import { isBlankView } from './cell-items';
import { paintPivotStyle } from './pivot-style';

/** Maximum cached cell views before evicting old entries during long scrolling. */
const MAX_CACHED_VIEWS = 10_000;

export interface ViewSource {
	workbook(): Workbook | undefined;
	sheet(): Worksheet | undefined;
	sheetIndex(): number;
	session(): EditSession | undefined;
}

interface CfBounds {
	minRow: number;
	maxRow: number;
	minCol: number;
	maxCol: number;
}

function computeCfBounds(sheet: Worksheet): CfBounds | null {
	if (sheet.conditionalFormats.length === 0) return null;
	let minRow = Infinity;
	let maxRow = -1;
	let minCol = Infinity;
	let maxCol = -1;
	for (const cf of sheet.conditionalFormats) {
		for (const r of cf.ranges) {
			if (r.start.row < minRow) minRow = r.start.row;
			if (r.end.row > maxRow) maxRow = r.end.row;
			if (r.start.col < minCol) minCol = r.start.col;
			if (r.end.col > maxCol) maxCol = r.end.col;
		}
	}
	return maxRow >= 0 ? { minRow, maxRow, minCol, maxCol } : null;
}

const cfCovers = (sheet: Worksheet, bounds: CfBounds | null, row: number, col: number): boolean => {
	if (!bounds) return false;
	if (row < bounds.minRow || row > bounds.maxRow || col < bounds.minCol || col > bounds.maxCol) {
		return false;
	}
	return sheet.conditionalFormats.some((cf) =>
		cf.ranges.some(
			(r) => row >= r.start.row && row <= r.end.row && col >= r.start.col && col <= r.end.col,
		),
	);
};

export class CellViewCache {
	#views = new Map<number, CellView | null>();
	#cf: ConditionalFormatEvaluator | undefined;
	#cfReady = false;
	/** Conditional-format statistics, kept across `clear` for the formats no change reached. */
	#stats = new ConditionalStatsCache();
	/** The engine and value generation the kept statistics were taken at. */
	#statsAt: { calc: EditSession['calc']; generation: number } | undefined;
	#overlay: SheetOverlayIndex | undefined;
	#overlaySheet: Worksheet | undefined;
	#cfBounds: CfBounds | null | undefined;
	#cfBoundsSheet: Worksheet | undefined;
	#tables: { sheet: Worksheet; at: ReturnType<typeof tableStyles> | undefined } | undefined;
	#source: ViewSource;

	constructor(source: ViewSource) {
		this.#source = source;
	}

	clear(): void {
		this.#views.clear();
		this.#cf = undefined;
		this.#cfReady = false;
		this.#overlay = undefined;
		this.#overlaySheet = undefined;
		this.#cfBounds = undefined;
		this.#cfBoundsSheet = undefined;
		this.#tables = undefined;
	}

	/** The core view of a cell; null when it paints nothing. */
	get(row: number, col: number): CellView | null {
		const key = cellKey(row, col);
		const hit = this.#views.get(key);
		if (hit !== undefined) return hit;
		const workbook = this.#source.workbook();
		const sheet = this.#source.sheet();
		let result: CellView | null = null;
		if (workbook && sheet) {
			const overlay = this.#overlayFor(sheet);
			const stored = getCell(sheet, row, col);
			const pivot = pivotTableAt(sheet, { row, col });
			const tableStyle = this.#tableStylesFor(workbook, sheet)?.(row, col);
			const plain =
				!stored &&
				!pivot &&
				!tableStyle &&
				(sheet.rowInfo.get(row)?.styleId ?? overlay.columnStyleId(col)) === 0 &&
				!cfCovers(sheet, this.#cfBoundsFor(sheet), row, col) &&
				!hasSparklineAt(sheet, row, col);
			if (!plain) {
				const view = cellView(workbook, this.#source.sheetIndex(), row, col, this.#evaluator(), {
					overlay,
					...(tableStyle ? { tableStyle } : {}),
				});
				if (pivot) paintPivotStyle(view, pivot, row, col, workbook.theme);
				result = isBlankView(view) ? null : view;
			}
		}
		if (this.#views.size >= MAX_CACHED_VIEWS) this.#views.clear();
		this.#views.set(key, result);
		return result;
	}

	/** Each table's style projected onto its cells, for a sheet with tables. */
	#tableStylesFor(workbook: Workbook, sheet: Worksheet) {
		if (this.#tables?.sheet !== sheet)
			this.#tables = {
				sheet,
				at: sheet.tables.length ? tableStyles(workbook, sheet) : undefined,
			};
		return this.#tables.at;
	}

	#cfBoundsFor(sheet: Worksheet): CfBounds | null {
		if (this.#cfBounds === undefined || this.#cfBoundsSheet !== sheet) {
			this.#cfBounds = computeCfBounds(sheet);
			this.#cfBoundsSheet = sheet;
		}
		return this.#cfBounds;
	}

	#overlayFor(sheet: Worksheet): SheetOverlayIndex {
		if (!this.#overlay || this.#overlaySheet !== sheet) {
			this.#overlay = new SheetOverlayIndex(sheet);
			this.#overlaySheet = sheet;
		}
		return this.#overlay;
	}

	#evaluator(): ConditionalFormatEvaluator | undefined {
		if (this.#cfReady) return this.#cf;
		this.#cfReady = true;
		const workbook = this.#source.workbook();
		const session = this.#source.session();
		const sheet = this.#source.sheet();
		if (!workbook || !sheet?.conditionalFormats.length) return undefined;
		try {
			// One read scope per evaluator: the ranges and aggregates its formulas read are kept
			// until the next model change drops this evaluator.
			const calc = session?.calc;
			const evaluate = calc?.readScope();
			const sheetIndex = this.#source.sheetIndex();
			let statsCache: ConditionalStatsCache | undefined;
			if (calc) {
				const kept = this.#statsAt;
				const changed = kept?.calc === calc ? calc.changedSince(kept.generation) : undefined;
				this.#stats.forget(sheet, sheetIndex, changed);
				this.#statsAt = { calc, generation: calc.generation() };
				statsCache = this.#stats;
			}
			this.#cf = createConditionalFormatEvaluator(
				workbook,
				sheetIndex,
				(formula, at) => (evaluate ? evaluate(formula, at) : null),
				statsCache ? { statsCache } : {},
			);
		} catch {
			this.#cf = undefined;
		}
		return this.#cf;
	}
}
