// The editor context every UI module (grid, formula bar, sheet tabs, commands, dialogs) receives.
// Shapes are fixed by the UI contract; the shell (component.ts) is the only implementation.
import type {
	CellAddress,
	CellRange,
	EditSession,
	RemoteRange,
	SplitPane,
	Workbook,
} from '../index';
import type { CommandRegistry } from './commands';
import type { DialogRegistry } from './dialogs';

export interface Selection {
	sheet: number;
	active: CellAddress;
	anchor: CellAddress;
	ranges: CellRange[];
	/**
	 * Index in the sheet's drawings of the selected picture or chart. While set, the drawing (not
	 * the cells) is the selection: the Chart Design tab follows it and Delete removes it. Any
	 * cell selection change clears it.
	 */
	drawing?: number | undefined;
	/** Multiple drawings for Arrange commands; drawing is the primary item. */
	drawings?: number[] | undefined;
	/**
	 * A child of the selected group picked in the Selection Pane: its position path from the group
	 * (`[2, 0]` is the first child of the third child). Bring Forward and Send Backward then move
	 * that child inside its group. Cleared by any other selection change.
	 */
	groupChild?: number[] | undefined;
}

export interface SelectionModel {
	get(): Selection;
	set(next: Partial<Selection> & { ranges?: CellRange[] }): void;
	onChange(listener: (selection: Selection) => void): () => void;
}

/** Implemented by the grid module and attached through `ctx.attachGrid`. */
export interface GridController {
	focus(): void;
	scrollTo(address: CellAddress): void;
	/** Repaints after a model change. */
	invalidate(): void;
	/** Starts the in-cell editor (F2 or typing). */
	beginEdit(initialText?: string): void;
	commitEdit(): boolean;
	cancelEdit(): void;
	isEditing(): boolean;
	/** Width in CSS pixels of `text` drawn with a CSS font shorthand. */
	measureText(text: string, font: string): number;
	zoom(): number;
	setZoom(percent: number): void;
	/** The split View > Split makes with `active` selected, and the first cell of its scrolling pane. */
	splitAt?(active: CellAddress): { split: SplitPane; topLeft: CellAddress } | undefined;
	/**
	 * Measures text again (overflow, shrink to fit, mixed-run baselines) and repaints, keeping the
	 * selection, scroll and an edit in progress: called when font faces arrive.
	 */
	remeasure?(): void;
	/** Closes the grid's own drop-downs (AutoFilter menu, lists), as when the editor leaves the page. */
	closePopups?(): void;
	/** The Draw tab's surface over the cells (drawing, erasing, the lasso, Ink Replay). */
	ink?(): GridInk;
}

/** The Draw tab's tool over the cells; undefined turns drawing off (Select). */
export interface GridInkTool {
	tool: 'pen' | 'pencil' | 'highlighter' | 'eraser' | 'lasso';
	/** `#rrggbb`. */
	color: string;
	/** Pen width in CSS pixels at 100% zoom. */
	width: number;
	/** Draw with Touch: a finger draws instead of scrolling. */
	touch: boolean;
}

export interface GridInk {
	setTool(tool: GridInkTool | undefined): void;
	/** Shows or hides the Draw tab's ruler over the cells, with or without a tool. */
	setRuler?(on: boolean): void;
	/** Strokes held by the lasso, or a selected ink drawing. */
	hasSelection(): boolean;
	/** Ink to Shape on the selection; false when no shape was recognised. */
	inkToShape(): Promise<boolean>;
	/** Ink Replay of the sheet's ink; a second call stops it. */
	replay(): void;
	replaying(): boolean;
}

export interface EditorContext {
	readonly host: HTMLElement;
	readonly root: ShadowRoot;
	/** Undefined until a workbook is loaded. */
	session(): EditSession | undefined;
	/** Activate a worksheet button or drawing in the current document's VBA session. */
	runAssignedMacro?(name: string): boolean;
	/** Qualified local names offered for assignment by the enabled workbook. */
	buttonMacros?(): readonly string[] | undefined;
	/** Includes a new VBA project that has not reached the source package yet. */
	hasVbaEdits?(): boolean;
	/** Resolve a Ctrl+letter shortcut in the enabled workbook only. */
	macroShortcut?(key: string): string | undefined;
	workbook(): Workbook | undefined;
	activeSheet(): number;
	setActiveSheet(index: number): void;
	readonly selection: SelectionModel;
	readOnly(): boolean;
	/**
	 * The host's `customization.dataSources`: the providers Edit Links and Refresh use. Absent or
	 * undefined when the host supplies none (nothing is then fetched).
	 */
	dataSources?(): import('../../embedding/index').DataSourceCustomization | undefined;
	/** Whether the current edit session is bound to a shared workbook. */
	collaborationActive?(): boolean;
	/** English text is the key, like the Word editor. */
	t(key: string, vars?: Record<string, string | number>): string;
	readonly commands: CommandRegistry;
	readonly dialogs: DialogRegistry;
	grid(): GridController | undefined;
	attachGrid(grid: GridController): void;
	/** Fires after every session change, load and sheet switch. */
	onModelChange(listener: (change: unknown) => void): () => void;
	/** Refreshes ribbon and status bar state (debounced). */
	requestRender(): void;
	toast(message: string, kind?: 'info' | 'warning' | 'error'): void;
	/** Dispatches a public CustomEvent on the host; returns `!defaultPrevented`. */
	emit(type: string, detail: unknown): boolean;
	authorName(): string;
	/** Whether Replace and Replace All check data validation (`validateReplace`; default false). */
	validateReplace?(): boolean;
	locale(): string;
	/**
	 * The undo history Ctrl+Z, the ribbon and the Quick Access Toolbar drive: the edit session's
	 * own, or a collaboration binding's while the workbook is shared (so undo never publishes a
	 * snapshot restore as a local edit). Absent means the session's; read it through `historyOf`.
	 */
	history?(): EditHistory | undefined;
	/** Whether the workbook is in a room or joining one. */
	isCollaborating?(): boolean;
	/** Collaborators' selections on every sheet; the grid outlines those on the shown sheet. */
	remoteSelections?(): readonly RemoteRange[];
	/** Fires when collaborators' selections (or who is in the room) change. */
	onRemoteSelectionsChange?(listener: () => void): () => void;
}

/** The part of an edit session the undo and redo commands use. */
export type EditHistory = Pick<
	EditSession,
	'undo' | 'redo' | 'canUndo' | 'canRedo' | 'undoLabel' | 'redoLabel'
>;

/** The history undo and redo go through: the context's override, else the edit session. */
export function historyOf(ctx: EditorContext): EditHistory | undefined {
	return ctx.history ? ctx.history() : ctx.session();
}
