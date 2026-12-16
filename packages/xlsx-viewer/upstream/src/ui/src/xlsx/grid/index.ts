// `mountGrid(ctx, container)`: the virtualized worksheet grid. Wires the view, selection,
// in-cell editor, keyboard, pointer, clipboard, menus, drawings, indicators and accessibility,
// registers the grid's `edit.*` commands and attaches the GridController to the context.
import type { CellRange } from 'ooxml-core/xlsx';
import { createGridClipboard, type GridClipboard } from '../clipboard';
import type { EditorContext, GridController, Selection } from 'ooxml-core/xlsx/ui';
import { wireGridInk } from './ink-wiring';
import { CellEditor } from './cell-editor';
import { ensureStyle } from './dom';
import { drawingKeyDown } from './drawing-keys';
import { DrawingLayer } from './drawings';
import { GridA11y } from './grid-a11y';
import { gridCommands } from './grid-commands';
import { editorKeyDown, readyKeyDown, type KeyHost } from './grid-keys';
import { openMenuAtActive, wireMenus } from './grid-menus';
import { wirePointer } from './grid-pointer';
import { GridSelection } from './grid-selection';
import { GridView } from './grid-view';
import { followLink, wireTooltips } from './indicators';
import { installNotePopups } from './note-popups';
import { selectCell } from 'ooxml-core/xlsx/ui';
import { GRID_CSS } from './styles';
import { installSplitBars } from './split-bars';
import { FilterButtons } from './filter-buttons';
import { ValidationList } from './validation-list';
import { installRemoteSelections } from './remote-layer';
import { AUDIT_CSS, installAuditArrows } from './audit-layer';
import { installPageBreakPreview, PAGE_BREAK_CSS } from './page-break-layer';

export { editBridge, type EditBridge, type EditMode, type EditState } from 'ooxml-core/xlsx/ui';

/** The GridController plus the grid's status-bar mode. */
export interface GridControllerExt extends GridController {
	/** The grid's clipboard, which the Page Layout view reuses (events, marching ants). */
	clipboard: GridClipboard;
	/** Excel's mode indicator: 'ready' | 'enter' | 'edit' | 'point'. */
	mode(): string;
}

const structuralKinds = new Set(['structure', 'sheets', 'view', 'undo', 'redo', 'batch']);

export function mountGrid(ctx: EditorContext, container: HTMLElement): () => void {
	ensureStyle(ctx.root, 'xg', GRID_CSS);
	ensureStyle(ctx.root, 'xgpb', PAGE_BREAK_CSS);
	ensureStyle(ctx.root, 'xga', AUDIT_CSS);
	const view = new GridView(ctx, container);
	const selection = new GridSelection(view);
	const editor = new CellEditor(view, (move) => {
		if (move !== 'none') selection.advance(move);
	});
	const sink = editor.field.input;
	const drawings = new DrawingLayer(view);
	const list = new ValidationList(view, () => editor.focus());
	const filters = new FilterButtons(view, () => editor.focus());
	const a11y = new GridA11y(view, sink, () => editor.editing);
	// Entering or leaving edit mode moves assistive technology between the editor and the cell.
	let wasEditing = false;
	const offEditing = editor.bridge.onChange((state) => {
		if (state.editing === wasEditing) return;
		wasEditing = state.editing;
		a11y.sync();
	});
	const removeRemote = installRemoteSelections(view);
	const removePageBreaks = installPageBreakPreview(view);
	const removeSplitBars = installSplitBars(view);
	const removeAuditArrows = installAuditArrows(view);
	let marqueeSheet = -1;
	const clipboard = createGridClipboard({
		ctx,
		sink,
		isEditing: () => editor.editing,
		setMarquee(range, sheet) {
			marqueeSheet = sheet;
			view.overlay.copyRange = range;
			view.schedule();
		},
		selectRange(range: CellRange) {
			selection.set({
				sheet: view.sheetIndex(),
				active: { ...range.start },
				anchor: { ...range.start },
				ranges: [range],
			});
		},
	});
	const openFilterAtActive = (): boolean => {
		const filter = view.sheet()?.autoFilter;
		const { row, col } = ctx.selection.get().active;
		if (
			!filter ||
			row !== filter.range.start.row ||
			col < filter.range.start.col ||
			col > filter.range.end.col
		)
			return false;
		filters.open(col);
		return true;
	};
	const keyHost: KeyHost = {
		view,
		selection,
		editor,
		openCellMenu: () => openMenuAtActive(view, () => editor.focus()),
		openValidationList: () => openFilterAtActive() || list.open(true),
		clearMarquee: () => clipboard.clearMarquee(),
		prepareCopy: (cut) => clipboard.prepareNativeCopy(cut),
	};
	const onKey = (event: KeyboardEvent) => {
		if (editor.editing) return editorKeyDown(keyHost, event);
		if (
			event.isTrusted &&
			event.ctrlKey &&
			!event.metaKey &&
			!event.altKey &&
			!event.isComposing &&
			!event.defaultPrevented &&
			/^\p{L}$/u.test(event.key)
		) {
			const letter = event.shiftKey ? event.key.toUpperCase() : event.key.toLowerCase();
			const name = ctx.macroShortcut?.(letter);
			if (name && (event.repeat || ctx.runAssignedMacro?.(name))) {
				event.preventDefault();
				event.stopPropagation();
				return;
			}
		}
		if (drawingKeyDown(ctx, drawings, event)) return;
		readyKeyDown(keyHost, event);
	};
	sink.addEventListener('keydown', onKey);

	const disposers: (() => void)[] = [
		wirePointer({
			view,
			selection,
			editor,
			followLink: (row, col) => followLink(view, selection, row, col),
			fill(source, target) {
				ctx.session()?.fill(view.sheetIndex(), source, target);
				selection.set({ ...selection.get(), ranges: [target] });
			},
			inking: (event) => inkWiring.inking(event),
		}),
		wireTooltips(view),
		installNotePopups(view),
		wireMenus(view, () => editor.focus()),
	];
	view.corner.addEventListener('pointerdown', (event) => {
		event.preventDefault();
		event.stopPropagation();
		if (editor.editing && !editor.commit('none', false)) return;
		selection.all();
		editor.focus();
	});
	view.view.addEventListener('pointerdown', (event) => {
		if (!(event.target as Element).closest('.xg-obj')) drawings.deselect();
	});

	ctx.commands.registerAll(
		gridCommands({
			clipboard,
			cancelEdit: () => editor.cancel(),
			isEditing: () => editor.editing,
			selectAll: () => selection.all(),
			openValidationList: () => openFilterAtActive() || list.open(true),
		}),
	);

	// The editor core keeps each sheet's selection (and emits selection-change, once, with the
	// shared A1 formatter); the grid only falls back to the file's selection when it mounts on a
	// sheet the selection does not belong to.
	let shownSheet = view.sheet();
	let shownWorkbook = view.workbook();
	let shownReferenceStyle = shownWorkbook?.refMode;
	const restoreSelection = () => {
		const sheet = view.sheet();
		const index = view.sheetIndex();
		const fromFile = sheet?.view.selection;
		if (fromFile?.ranges.length)
			ctx.selection.set({
				sheet: index,
				active: fromFile.active,
				anchor: fromFile.active,
				ranges: fromFile.ranges,
			});
		else ctx.selection.set(selectCell(index, sheet, { row: 0, col: 0 }));
	};
	const onSelection = (next: Selection) => {
		a11y.update(next);
		view.schedule();
		ctx.requestRender();
	};
	const offSelection = ctx.selection.onChange(onSelection);
	const onModel = (change: unknown) => {
		const workbook = view.workbook();
		const sheet = view.sheet();
		const referenceStyleChanged = shownReferenceStyle !== workbook?.refMode;
		shownReferenceStyle = workbook?.refMode;
		drawings.invalidate();
		if (workbook !== shownWorkbook || sheet !== shownSheet) {
			if (editor.editing) editor.end();
			if (marqueeSheet >= 0) clipboard.clearMarquee();
			shownWorkbook = workbook;
			shownSheet = sheet;
			view.scroller.scrollLeft = 0;
			view.scroller.scrollTop = 0;
			view.rebuild();
			if (ctx.selection.get().sheet !== view.sheetIndex() || !workbook) restoreSelection();
			// The selection may have moved before the view did; describe the cell on this sheet.
			else a11y.update(ctx.selection.get());
			const top = sheet?.view.topLeft;
			if (top) view.showTopLeft(top);
			return;
		}
		const kind =
			typeof change === 'object' && change && 'kind' in change
				? String((change as { kind: unknown }).kind)
				: '';
		const structural =
			typeof change === 'object' &&
			change !== null &&
			(change as { structural?: unknown }).structural === true;
		if (structural || structuralKinds.has(kind) || !kind) view.rebuild();
		else view.invalidate();
		if (referenceStyleChanged) a11y.update(ctx.selection.get());
	};
	const offModel = ctx.onModelChange(onModel);

	const resize =
		typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => view.schedule());
	resize?.observe(view.root);

	// The Draw tab's surface, loaded on first use.
	const inkWiring = wireGridInk(view);

	const controller: GridControllerExt = {
		focus: () => editor.focus(),
		scrollTo: (address) => view.reveal(address.row, address.col),
		invalidate: () => view.invalidate(),
		beginEdit(initialText) {
			if (initialText === undefined) editor.begin({ mode: 'edit' });
			else editor.begin({ mode: 'enter', text: initialText });
		},
		commitEdit: () => editor.commit('none', false),
		cancelEdit: () => editor.cancel(),
		isEditing: () => editor.editing,
		measureText: (text, font) => view.measurer.measure(text, font),
		remeasure: () => {
			view.measurer.clear();
			drawings.redraw();
			view.invalidate();
		},
		clipboard,
		zoom: () => view.zoom(),
		setZoom: (percent) => view.setZoom(percent),
		splitAt: (active) => view.splitAt(active),
		mode: () => editor.bridge.state().mode,
		closePopups: () => {
			list.close();
			filters.close();
			drawings.closeDropDown();
		},
		ink: () => inkWiring.ink,
	};
	ctx.attachGrid(controller);
	if (ctx.selection.get().sheet !== view.sheetIndex()) restoreSelection();
	a11y.update(ctx.selection.get());
	a11y.sync();

	return () => {
		offSelection();
		offEditing();
		offModel();
		resize?.disconnect();
		sink.removeEventListener('keydown', onKey);
		for (const dispose of disposers) dispose();
		clipboard.destroy();
		list.close();
		filters.destroy();
		drawings.destroy();
		inkWiring.destroy();
		editor.destroy();
		a11y.destroy();
		removeRemote();
		removePageBreaks();
		removeSplitBars();
		removeAuditArrows();
		view.destroy();
	};
}
