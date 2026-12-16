// The virtualized grid: a native scroller whose sticky view holds four quadrant planes (frozen
// corner, frozen rows, frozen columns, scrolling cells) plus row/column headers. Only visible
// rows and columns get nodes; a scroll moves plane transforms and paints the cells that came
// into view (one paint per animation frame).
import {
	createWorksheet,
	createGridMetrics,
	getCell,
	mergeAt,
	visibleCells,
	splitToPx,
	splitVisible,
	splitAtCell,
	type CellAddress,
	type CellRange,
	type SplitPane,
	type CellView,
	type GridMetrics,
	type Workbook,
	type VisibleCells,
	type Worksheet,
} from 'ooxml-core/xlsx';
import {
	auditState,
	findErrorsInRange,
	onAuditChange,
	type EditorContext,
} from 'ooxml-core/xlsx/ui';
import { buildItems } from 'ooxml-core/xlsx/ui';
import { fitNumber } from 'ooxml-core/xlsx/ui';
import { CellLayer } from './cell-layer';
import { h, nextFrame, place } from './dom';
import {
	columnHeaderHeight,
	GridGeometry,
	QUADRANTS,
	rowHeaderWidth,
	scrollToReveal,
	type Hit,
	type Quadrant,
	type Selection,
} from 'ooxml-core/xlsx/ui';
import { GridlineLayer } from './gridlines';
import { paintChrome, type HeaderPane } from './pane-chrome';
import { CellViewCache } from 'ooxml-core/xlsx/ui';
import { HeaderLayer } from './headers';
import { createTextMeasurer, type TextMeasurer } from './measure';
import { SelectionLayer, type OverlayState } from './selection-layer';
import { cellRange } from 'ooxml-core/xlsx/ui';
import { workbookImageUrl } from '../header-image';

interface QuadrantNodes {
	box: HTMLDivElement;
	plane: HTMLDivElement;
	cells: CellLayer;
	lines: GridlineLayer;
	overlay: SelectionLayer;
	drawings: HTMLDivElement;
}

const EMPTY_SHEET = createWorksheet('Sheet1', 1);

/** Within one set of metrics, hidden rows and columns between these edges are fixed. */
function sameIndices(previous: readonly number[], next: readonly number[]): boolean {
	const last = next.length - 1;
	return (
		previous.length === next.length && previous[0] === next[0] && previous[last] === next[last]
	);
}

export type PaintHook = (view: GridView) => void;

export class GridView {
	readonly ctx: EditorContext;
	readonly doc: Document;
	readonly root: HTMLDivElement;
	readonly scroller: HTMLDivElement;
	readonly space: HTMLDivElement;
	readonly view: HTMLDivElement;
	readonly corner: HTMLDivElement;
	readonly quads = {} as Record<Quadrant, QuadrantNodes>;
	readonly colHeaders: { frozen: HeaderPane; scroll: HeaderPane };
	readonly rowHeaders: { frozen: HeaderPane; scroll: HeaderPane };
	readonly measurer: TextMeasurer;
	readonly overlay: Pick<OverlayState, 'copyRange' | 'references' | 'fillPreview'> = {};
	readonly hooks = new Set<PaintHook>();
	metrics!: GridMetrics;
	geometry!: GridGeometry;
	/** The rows and columns the last paint showed, per pane. */
	visible: VisibleCells = { rows: [], cols: [], frozenRows: [], frozenCols: [] };
	extentRow = 0;
	extentCol = 0;
	#cache: CellViewCache = new CellViewCache({
		workbook: () => this.workbook(),
		sheet: () => this.sheet(),
		sheetIndex: () => this.sheetIndex(),
		session: () => this.ctx.session(),
	});
	#cancelFrame: (() => void) | undefined;
	#zoomOverride = new Map<Worksheet, number>();
	/** The horizontal and vertical lines: freeze lines, or the draggable split bars. */
	readonly barH: HTMLDivElement;
	readonly barV: HTMLDivElement;
	/** Bar positions (pixels) while a split bar is being dragged. */
	splitDrag: { x?: number; y?: number } | undefined;
	#paintedMode: { sheet: Worksheet | undefined; kind: string; ox: number; oy: number } | undefined;
	#splitScroll = new WeakMap<Worksheet, { left: number; top: number }>();
	#sheetRef: Worksheet | undefined;
	#errorCells: Set<string> | undefined;
	#errorWindow: VisibleCells | undefined;
	#dataVersion = 0;
	#paintedCells:
		| {
				dataVersion: number;
				sheet: Worksheet | undefined;
				gridlines: boolean;
				background: string | undefined;
				geometry: GridGeometry;
				selection: Selection;
				numericColumns: boolean;
				overlay: Pick<OverlayState, 'copyRange' | 'references' | 'fillPreview' | 'showHandle'>;
		  }
		| undefined;
	#offAudit: (() => void) | undefined;
	#splitWheelBound = false;
	readonly #wheelHandler = (event: WheelEvent): void => this.#onWheel(event);

	constructor(ctx: EditorContext, container: HTMLElement) {
		this.ctx = ctx;
		this.doc = container.ownerDocument;
		const doc = this.doc;
		this.measurer = createTextMeasurer(doc);
		// The painted cells, lines and headers are hidden from assistive technology: the grid's
		// accessible rows and cells are a separate layer (grid-a11y.ts).
		this.root = h(doc, 'div', 'xg-root', { part: 'grid' });
		this.scroller = h(doc, 'div', 'xg-scroller');
		this.space = h(doc, 'div', 'xg-space');
		this.view = h(doc, 'div', 'xg-view');
		this.space.append(this.view);
		this.scroller.append(this.space);
		this.root.append(this.scroller);
		for (const q of QUADRANTS) {
			const box = h(doc, 'div', `xg-q xg-q-${q}`);
			const plane = h(doc, 'div', 'xg-plane');
			const cells = new CellLayer(doc);
			const lines = new GridlineLayer(doc);
			const overlay = new SelectionLayer(doc);
			const drawings = h(doc, 'div', 'xg-drawings');
			for (const painted of [lines.element, cells.element, overlay.element])
				painted.setAttribute('aria-hidden', 'true');
			plane.append(lines.element, cells.element, overlay.element, drawings);
			box.append(plane);
			this.view.append(box);
			this.quads[q] = { box, plane, cells, lines, overlay, drawings };
		}
		const pane = (axis: 'row' | 'col'): HeaderPane => {
			const box = h(doc, 'div', `xg-hbox xg-hbox-${axis}`, { 'aria-hidden': 'true' });
			const layer = new HeaderLayer(doc, axis);
			box.append(layer.element);
			this.view.append(box);
			return { box, layer };
		};
		this.colHeaders = { frozen: pane('col'), scroll: pane('col') };
		this.rowHeaders = { frozen: pane('row'), scroll: pane('row') };
		this.corner = h(doc, 'div', 'xg-corner', { role: 'button', title: ctx.t('Select All') });
		this.barH = h(doc, 'div', 'xg-freeze-h');
		this.barV = h(doc, 'div', 'xg-freeze-v');
		this.view.append(this.corner, this.barH, this.barV);
		container.append(this.root);
		this.scroller.addEventListener(
			'scroll',
			() => {
				this.#syncSplitView();
				this.schedule();
			},
			{ passive: true },
		);
		this.#offAudit = onAuditChange(ctx, () => {
			this.#errorCells = undefined;
			this.#errorWindow = undefined;
			this.#dataVersion++;
			this.schedule();
		});
		this.rebuild();
	}

	workbook(): Workbook | undefined {
		return this.ctx.workbook();
	}
	sheetIndex(): number {
		return this.ctx.activeSheet();
	}
	sheet(): Worksheet | undefined {
		return this.workbook()?.sheets[this.sheetIndex()];
	}

	zoom(): number {
		const sheet = this.sheet();
		return (sheet && this.#zoomOverride.get(sheet)) ?? sheet?.view.zoom ?? 100;
	}
	/** Sets the zoom of the view shown (Normal, Page Layout or Page Break Preview), saved with the sheet (no undo step, as in Excel). */
	setZoom(percent: number): void {
		const sheet = this.sheet();
		if (!sheet) return;
		const value = Math.max(10, Math.min(400, Math.round(percent)));
		const session = this.ctx.session();
		if (session) {
			this.#zoomOverride.delete(sheet);
			session.setViewState(this.sheetIndex(), { zoom: value });
			return;
		}
		this.#zoomOverride.set(sheet, value);
		this.rebuild();
	}

	/** Recreates metrics (structure, sizes, zoom or sheet changed) and repaints. */
	rebuild(): void {
		const sheet = this.sheet();
		const same = sheet === this.#sheetRef;
		if (!same) {
			this.#sheetRef = sheet;
			for (const q of QUADRANTS) this.quads[q].cells.clear();
		}
		this.metrics = createGridMetrics(sheet ?? EMPTY_SHEET, { zoom: this.zoom() });
		this.extentRow = same ? Math.max(this.metrics.lastRow, this.extentRow) : this.metrics.lastRow;
		this.extentCol = same ? Math.max(this.metrics.lastCol, this.extentCol) : this.metrics.lastCol;
		this.clearViews();
		this.#layout();
		this.paint();
	}

	/** Drops cached cell views (after any model change) and schedules a repaint. */
	invalidate(): void {
		this.clearViews();
		this.schedule();
	}

	clearViews(): void {
		this.#cache.clear();
		this.#errorCells = undefined;
		this.#errorWindow = undefined;
		this.#dataVersion++;
	}

	/** Visible cells on the active sheet flagged by enabled background Error Checking rules. */
	#backgroundErrors(vis: VisibleCells): Set<string> {
		if (this.#errorCells && this.#errorWindow === vis) return this.#errorCells;
		const cells = new Set<string>();
		const wb = this.workbook();
		if (wb) {
			const rules = auditState(this.ctx).rules;
			if (rules.length > 0) {
				const sheetIndex = this.sheetIndex();
				const panes: [readonly number[], readonly number[]][] = [
					[vis.rows, vis.cols],
					[vis.frozenRows, vis.cols],
					[vis.rows, vis.frozenCols],
					[vis.frozenRows, vis.frozenCols],
				];
				for (const [rows, cols] of panes) {
					if (!rows.length || !cols.length) continue;
					const range: CellRange = {
						start: { row: rows[0]!, col: cols[0]! },
						end: { row: rows[rows.length - 1]!, col: cols[cols.length - 1]! },
					};
					for (const issue of findErrorsInRange(wb, sheetIndex, range, rules))
						cells.add(`${issue.row}:${issue.col}`);
				}
			}
		}
		this.#errorCells = cells;
		this.#errorWindow = vis;
		return cells;
	}

	/** Grows the scroll extent so `row`/`col` (and some margin) are reachable. */
	ensureExtent(row: number, col: number): void {
		const r = Math.max(this.extentRow, row + 30);
		const c = Math.max(this.extentCol, col + 10);
		if (r === this.extentRow && c === this.extentCol) return;
		this.extentRow = Math.min(r, 1_048_575);
		this.extentCol = Math.min(c, 16_383);
		this.#layout();
	}

	headerSizes(): { w: number; h: number } {
		if (this.sheet()?.view.showHeaders === false) return { w: 0, h: 0 };
		const zoom = this.metrics.zoom;
		return { w: rowHeaderWidth(this.extentRow, zoom), h: columnHeaderHeight(zoom) };
	}

	#layout(): void {
		const { w, h: hh } = this.headerSizes();
		this.space.style.width = `${w + this.metrics.totalWidth(this.extentCol)}px`;
		this.space.style.height = `${hh + this.metrics.totalHeight(this.extentRow)}px`;
	}

	#geometry(): GridGeometry {
		const { w, h: hh } = this.headerSizes();
		const width = this.scroller.clientWidth || this.root.clientWidth || 800;
		const height = this.scroller.clientHeight || this.root.clientHeight || 600;
		return new GridGeometry({
			metrics: this.metrics,
			freeze: this.sheet()?.view.freeze,
			headerW: w,
			headerH: hh,
			width,
			height,
			scrollLeft: this.scroller.scrollLeft,
			scrollTop: this.scroller.scrollTop,
			split: this.splitState(),
		});
	}

	/** The split window in pixels with the scroll of its left and top panes, or undefined. */
	splitState(): { x: number; y: number; left: number; top: number } | undefined {
		const sheet = this.sheet();
		const split = sheet?.view.split;
		if (!sheet || !split || (split.x <= 0 && split.y <= 0)) {
			// No split any more: a later one starts from its own top-left cell.
			if (sheet) this.#splitScroll.delete(sheet);
			return undefined;
		}
		const zoom = this.metrics.zoom;
		const x = this.splitDrag?.x ?? splitToPx(split.x, zoom);
		const y = this.splitDrag?.y ?? splitToPx(split.y, zoom);
		let scroll = this.#splitScroll.get(sheet);
		if (!scroll) {
			scroll = {
				left: split.topLeft ? this.metrics.colLeft(split.topLeft.col) : 0,
				top: split.topLeft ? this.metrics.rowTop(split.topLeft.row) : 0,
			};
			this.#splitScroll.set(sheet, scroll);
		}
		return { x, y, left: scroll.left, top: scroll.top };
	}

	/** The split View > Split makes with `active` selected, from the painted window. */
	splitAt(active: CellAddress): { split: SplitPane; topLeft: CellAddress } | undefined {
		const g = this.#geometry();
		const split = splitAtCell(
			this.metrics,
			active,
			{ left: g.mainOx, top: g.mainOy },
			{ width: g.cellsW, height: g.cellsH },
		);
		if (!split) return undefined;
		const topLeft = { row: this.metrics.rowAt(g.mainOy), col: this.metrics.colAt(g.mainOx) };
		return { split, topLeft };
	}

	/**
	 * Writes the panes' scroll positions into the sheet view, as Excel saves them: the scrolling
	 * pane's first cell is `pane/@topLeftCell` (`view.topLeft`), the top-left pane's `split.topLeft`.
	 */
	#syncSplitView(): void {
		const view = this.sheet()?.view;
		const state = this.splitState();
		if (!view?.split || !state || this.splitDrag) return;
		const m = this.metrics;
		const g = this.#geometry();
		const main = { row: m.rowAt(g.scrollTop), col: m.colAt(g.scrollLeft) };
		const first = {
			row: m.rowAt(state.y > 0 ? state.top : g.scrollTop),
			col: m.colAt(state.x > 0 ? state.left : g.scrollLeft),
		};
		const differs = (a: CellAddress | undefined, b: CellAddress) =>
			!a || a.row !== b.row || a.col !== b.col;
		if (differs(view.topLeft, main)) view.topLeft = main;
		if (differs(view.split.topLeft, first)) view.split.topLeft = first;
	}

	/** Shows `cell` at the top-left of the scrolling pane (a loaded sheet's saved scroll position). */
	showTopLeft(cell: CellAddress): void {
		if (!this.sheet()?.view.split) return this.reveal(cell.row, cell.col);
		this.ensureExtent(cell.row, cell.col);
		this.scroller.scrollLeft = this.metrics.colLeft(cell.col);
		this.scroller.scrollTop = this.metrics.rowTop(cell.row);
		this.schedule();
	}

	/** Wheel over the top or left panes of a split scrolls that pane, not the native scroller. */
	#onWheel(event: WheelEvent): void {
		const sheet = this.sheet();
		const split = this.splitState();
		const scroll = sheet && this.#splitScroll.get(sheet);
		if (!split || !scroll || event.ctrlKey) return;
		const { x, y } = this.clientToView(event.clientX, event.clientY);
		const g = this.geometry;
		const inLeft = split.x > 0 && x >= g.headerW && x < g.headerW + split.x;
		const inTop = split.y > 0 && y >= g.headerH && y < g.headerH + split.y;
		if (!inLeft && !inTop) return;
		const swap = event.shiftKey && !event.deltaX;
		let dx = swap ? event.deltaY : event.deltaX;
		let dy = swap ? 0 : event.deltaY;
		if (event.deltaMode === 1) {
			dx *= 40;
			dy *= 40;
		}
		// The left panes share columns, the top panes share rows: only the other axis is native.
		if (inLeft) scroll.left = Math.max(0, scroll.left + dx);
		else this.scroller.scrollLeft += dx;
		if (inTop) scroll.top = Math.max(0, scroll.top + dy);
		else this.scroller.scrollTop += dy;
		event.preventDefault();
		this.#syncSplitView();
		this.schedule();
	}

	schedule(): void {
		if (this.#cancelFrame) return;
		this.#cancelFrame = nextFrame(this.root, () => {
			this.#cancelFrame = undefined;
			this.paint();
		});
	}

	/** The cached core view of a cell; null when it paints nothing. */
	cellViewAt(row: number, col: number): CellView | null {
		return this.#cache.get(row, col);
	}

	/** The active cell's range, merge-expanded. */
	activeRange(): CellRange {
		const active = this.ctx.selection.get().active;
		const sheet = this.sheet();
		return (sheet && mergeAt(sheet, active.row, active.col)) ?? cellRange(active);
	}

	clientToView(clientX: number, clientY: number): { x: number; y: number } {
		const rect = this.view.getBoundingClientRect();
		return { x: clientX - rect.left, y: clientY - rect.top };
	}

	hitClient(clientX: number, clientY: number): Hit {
		const { x, y } = this.clientToView(clientX, clientY);
		return this.geometry.hit(x, y);
	}

	/** Scrolls so a cell is fully visible in the scrolling pane. */
	reveal(row: number, col: number): void {
		this.ensureExtent(row, col);
		this.geometry = this.#geometry();
		const next = scrollToReveal(this.geometry, row, col);
		if (next.left !== this.scroller.scrollLeft) this.scroller.scrollLeft = next.left;
		if (next.top !== this.scroller.scrollTop) this.scroller.scrollTop = next.top;
		this.schedule();
	}

	paint(): void {
		this.#cancelFrame?.();
		this.#cancelFrame = undefined;
		let g = this.#geometry();
		const sheet = this.sheet();
		// Frozen scroll is relative to the frozen edge, split scroll is absolute: keep the window
		// where it was when one replaces the other.
		const before = this.#paintedMode;
		if (before && before.sheet === sheet && before.kind !== g.mode && g.mode !== 'none') {
			if (before.kind === 'freeze' && g.mode === 'split') {
				this.scroller.scrollLeft = before.ox;
				this.scroller.scrollTop = before.oy;
			} else if (before.kind === 'split' && g.mode === 'freeze') {
				this.scroller.scrollLeft = Math.max(0, before.ox - g.frozenW);
				this.scroller.scrollTop = Math.max(0, before.oy - g.frozenH);
			}
			g = this.#geometry();
		}
		this.geometry = g;
		const needSplitWheel = g.mode === 'split';
		if (needSplitWheel !== this.#splitWheelBound) {
			this.#splitWheelBound = needSplitWheel;
			if (needSplitWheel) {
				this.view.addEventListener('wheel', this.#wheelHandler, { passive: false });
			} else {
				this.view.removeEventListener('wheel', this.#wheelHandler);
			}
		}
		this.#paintedMode = { sheet, kind: g.mode, ox: g.mainOx, oy: g.mainOy };
		if (g.scrollTop + g.height > this.metrics.totalHeight(this.extentRow) - 400)
			this.ensureExtent(this.extentRow + 200, 0);
		if (g.scrollLeft + g.width > this.metrics.totalWidth(this.extentCol) - 300)
			this.ensureExtent(0, this.extentCol + 10);
		const freeze = sheet?.view.freeze;
		const viewport = {
			scrollLeft: g.scrollLeft,
			scrollTop: g.scrollTop,
			width: g.cellsW + 40,
			height: g.cellsH + 30,
		};
		const window = g.split
			? splitVisible(this.metrics, {
					...g.split,
					mainLeft: g.scrollLeft,
					mainTop: g.scrollTop,
					width: viewport.width,
					height: viewport.height,
				})
			: visibleCells(this.metrics, viewport, freeze);
		const prev = this.#paintedCells;
		const previousGeometry = prev?.geometry;
		const newMetrics = previousGeometry?.metrics !== this.metrics || prev?.sheet !== sheet;
		const sameWindow =
			!newMetrics &&
			sameIndices(this.visible.rows, window.rows) &&
			sameIndices(this.visible.cols, window.cols) &&
			sameIndices(this.visible.frozenRows, window.frozenRows) &&
			sameIndices(this.visible.frozenCols, window.frozenCols);
		if (!sameWindow) this.visible = window;
		const vis = this.visible;
		const layoutChanged =
			!previousGeometry ||
			previousGeometry.width !== g.width ||
			previousGeometry.height !== g.height ||
			previousGeometry.headerW !== g.headerW ||
			previousGeometry.headerH !== g.headerH ||
			previousGeometry.frozenW !== g.frozenW ||
			previousGeometry.frozenH !== g.frozenH ||
			previousGeometry.fRows !== g.fRows ||
			previousGeometry.fCols !== g.fCols ||
			previousGeometry.mode !== g.mode;
		if (layoutChanged) {
			this.view.style.width = `${g.width}px`;
			this.view.style.height = `${g.height}px`;
		}
		const zoom = this.metrics.zoom;
		const selection = this.ctx.selection.get();
		const overlay = { ...this.overlay, showHandle: !this.ctx.readOnly() };
		const gridlines = sheet?.view.showGridLines !== false;
		const workbook = this.workbook();
		const image = sheet?.backgroundPicture;
		const background = workbook && image ? workbookImageUrl(workbook, image) : undefined;
		const backgroundChanged = prev?.background !== background;
		if (backgroundChanged) {
			this.view.toggleAttribute('data-sheet-background', background !== undefined);
			if (background) this.view.style.setProperty('--xg-background', `url("${background}")`);
			else this.view.style.removeProperty('--xg-background');
		}
		const maxRow =
			Math.max(vis.rows[vis.rows.length - 1] ?? 0, vis.frozenRows[vis.frozenRows.length - 1] ?? 0) +
			1;
		const maxCol =
			Math.max(vis.cols[vis.cols.length - 1] ?? 0, vis.frozenCols[vis.frozenCols.length - 1] ?? 0) +
			1;
		const dataChanged = prev?.dataVersion !== this.#dataVersion;
		const repaint = dataChanged || !sameWindow || layoutChanged || prev?.gridlines !== gridlines;
		const numericColumns = this.ctx.workbook()?.refMode === 'R1C1';
		const headersChanged =
			!sameWindow ||
			layoutChanged ||
			prev?.selection !== selection ||
			prev?.numericColumns !== numericColumns;
		const overlayChanged =
			headersChanged ||
			dataChanged ||
			prev?.overlay.copyRange !== overlay.copyRange ||
			prev?.overlay.references !== overlay.references ||
			prev?.overlay.fillPreview !== overlay.fillPreview ||
			prev?.overlay.showHandle !== overlay.showHandle;
		this.#paintedCells = {
			dataVersion: this.#dataVersion,
			sheet,
			gridlines,
			background,
			geometry: g,
			selection,
			numericColumns,
			overlay,
		};
		const activeRange = overlayChanged ? this.activeRange() : undefined;
		const errorCells = repaint && sheet ? this.#backgroundErrors(vis) : undefined;
		for (const q of QUADRANTS) {
			const nodes = this.quads[q];
			if (layoutChanged) {
				const box = g.box(q);
				nodes.box.hidden = box.w <= 0 || box.h <= 0;
				if (!nodes.box.hidden) place(nodes.box, box.x, box.y, box.w, box.h);
			}
			if (nodes.box.hidden) continue;
			const { ox, oy } = g.origin(q);
			const prior = previousGeometry?.origin(q);
			if (layoutChanged || backgroundChanged || prior?.ox !== ox || prior.oy !== oy) {
				nodes.box.style.backgroundPosition = background ? `${-ox}px ${-oy}px` : '';
				nodes.plane.style.transform = `translate3d(${-ox}px, ${-oy}px, 0)`;
			}
			if (repaint) {
				const rows = q === 'top' || q === 'corner' ? vis.frozenRows : vis.rows;
				const cols = q === 'left' || q === 'corner' ? vis.frozenCols : vis.cols;
				nodes.lines.render(this.metrics, rows, cols, gridlines);
				if (sheet)
					nodes.cells.render(
						buildItems({
							sheet,
							metrics: this.metrics,
							zoom,
							rows,
							cols,
							view: (r, c) => this.cellViewAt(r, c),
							measure: (text, font) => this.measurer.measure(text, font),
							hasFormula: (r, c) => getCell(sheet, r, c)?.formula !== undefined,
							hasErrorMark: (r, c) => errorCells?.has(`${r}:${c}`) ?? false,
							fitNumber: (r, c, width, font) =>
								fitNumber(this.workbook(), sheet, r, c, width, (text) =>
									this.measurer.measure(text, font),
								),
						}),
						zoom,
					);
			}
			if (overlayChanged)
				nodes.overlay.render(this.metrics, {
					...overlay,
					selection: selection.sheet === this.sheetIndex() ? selection : undefined,
					activeRange,
					maxRow,
					maxCol,
				});
		}
		paintChrome(
			{
				colHeaders: this.colHeaders,
				rowHeaders: this.rowHeaders,
				corner: this.corner,
				freezeH: this.barH,
				freezeV: this.barV,
			},
			g,
			this.metrics,
			vis,
			selection,
			layoutChanged,
			headersChanged,
			numericColumns,
		);
		for (const hook of this.hooks) hook(this);
	}

	destroy(): void {
		this.#cancelFrame?.();
		this.#offAudit?.();
		this.#offAudit = undefined;
		if (this.#splitWheelBound) {
			this.#splitWheelBound = false;
			this.view.removeEventListener('wheel', this.#wheelHandler);
		}
		this.root.remove();
		for (const q of QUADRANTS) this.quads[q].cells.clear();
		this.hooks.clear();
	}
}
