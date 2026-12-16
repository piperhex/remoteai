import type { ViewStatePatch } from '../view-zoom';
import type { PivotChartButton } from '../pivot/chart-binding';
import type { ChartExSpace } from '../../chart/ex/model';
import type { DocumentPropertiesPatch } from './doc-properties';
import type { ThemePatch } from './theme';
import type { DataTableRequest } from './data-table';
import type { GoalSeekRequest, GoalSeekResult } from './goal-seek';
import type { ScenarioDraft } from './scenarios';
import type { CustomViewDraft } from './custom-views';
import type { ExternalChange } from './external';
import type { CellAddress, CellRange } from '../address';
import type {
	CommentMention,
	FilterCriteria,
	BorderEdge,
	CellStyle,
	UnsupportedDrawingObject,
	CellValue,
	ChartObject,
	Color,
	PivotTableOptions,
	PivotTablePatch,
	ConditionalFormat,
	ImageObject,
	DataValidation,
	DefinedName,
	DrawingAnchor,
	FreezePane,
	SplitPane,
	Hyperlink,
	PageSetup,
	PrintOptions,
	SheetProtection,
	SheetState,
	SheetView,
	IgnoredError,
	Table,
	Workbook,
	ReferenceStyle,
} from '../model';
import type { FontView } from '../layout/types';
import type { StylePatch } from '../styles';
import type { CalcEngine } from './deps';
import type { ChartPatch } from './charts';
import type { SmartArtEditResult, SmartArtInsertion, SmartArtLayoutChange } from './smart-art';
import type { DiagramNodeEdit } from '../../diagram/edit/node-edit';
import type { DiagramFormatChange } from '../../diagram/edit/format';
import type { ChartEditIntent } from '../../chart/edit/intent';
import type { TablePatch, TableRef } from './table-edits';
import type { SparklineGroupPatch } from './sparklines';
import type { RemoveSubtotalsResult, SubtotalOptions, SubtotalResult } from './subtotal';
import type { ConsolidateOptions, ConsolidateResult, ConsolidateSource } from './consolidate';
import type { FlashFillOptions, FlashFillResult } from './flash-fill';
import type { AdvancedFilterOptions, AdvancedFilterResult } from './advanced-filter';

/** Border presets of the ribbon's border drop-down. */
export type BorderPreset =
	| 'all'
	| 'outside'
	| 'thickOutside'
	| 'none'
	| 'top'
	| 'bottom'
	| 'left'
	| 'right'
	| 'inside'
	| 'insideH'
	| 'insideV'
	| 'thickBottom'
	| 'doubleBottom'
	| 'topAndBottom';

/** What `clearRange` removes. */
export type ClearWhat = 'all' | 'contents' | 'formats' | 'comments' | 'hyperlinks';

export type PasteMode =
	| 'all'
	| 'values'
	| 'formats'
	| 'formulas'
	| 'noBorders'
	| 'mergeFormats'
	| 'widths'
	| 'comments'
	| 'validation'
	| 'transpose';
export type PasteOperation = 'none' | 'add' | 'subtract' | 'multiply' | 'divide';

/** Paste content and independent modifiers. Legacy string modes remain supported. */
export interface PasteOptions {
	mode?: Exclude<PasteMode, 'transpose'>;
	transpose?: boolean;
	skipBlanks?: boolean;
	operation?: PasteOperation;
}
export type PasteRequest = PasteMode | PasteOptions;

/** AutoFill infers a series; Fill Down / Right repeat cells with translated formulas. */
export type FillMode = 'auto' | 'copy';

export type MergeMode = 'merge' | 'center' | 'across';

export type {
	ClipboardCell,
	ClipboardCells,
	ClipboardPayload,
	FindMatch,
	FindQuery,
} from './types-clipboard';
import type { TimelineSelection } from '../slicer/timeline-periods';
import type { SlicerPatch, SlicerSourceRef } from './slicers';
import type { SlicerConnectionRef } from './slicer-connections';
import type { TimelinePatch } from './timelines';
import type { ClipboardPayload, FindMatch, FindQuery } from './types-clipboard';

export type WorkbookChangeKind =
	| 'cells'
	| 'format'
	| 'structure'
	| 'sheets'
	| 'annotations'
	| 'view'
	| 'names'
	| 'batch'
	| 'undo'
	| 'redo'
	/** A collaborator's change applied through `applyExternal`. */
	| 'remote';

export interface WorkbookChange {
	kind: WorkbookChangeKind;
	/** Undo label of the edit. */
	label: string;
	/** The sheet the edit touched, when it touched one. */
	sheet?: number;
	ranges?: CellRange[];
	/** Committed cell commands in a non-structural batch, grouped in
	 * first-touch order. Excludes formatting, annotations and recalculation. */
	batchCells?: readonly { readonly sheet: number; readonly ranges: readonly CellRange[] }[];
	/** Rows, columns or sheets moved: views must rebuild metrics, not only repaint cells. */
	structural: boolean;
	/** Applied through `applyExternal` (a collaborator or a shared undo), not recorded in history. */
	external?: true;
	/** Cached formula results refreshed after their implementation finished loading. */
	deferredCalculation?: true;
	/** Ad hoc formulas can now be evaluated again. Workbook data did not change. */
	viewOnly?: true;
}

export interface ValidationFailure {
	ok: false;
	style: 'stop' | 'warning' | 'information';
	title?: string;
	message: string;
}

export type ValidationResult = { ok: true } | ValidationFailure;

export interface EditSessionOptions {
	/** Calculation options, including opt-in formula providers. */
	calcOptions?: import('../formula/index').CalcEngineOptions;
	/** Recalculate formulas after every edit (default true). */
	recalc?: boolean;
	/** Undo depth (default 100). */
	historyLimit?: number;
	/** Base of new sheet names (`Sheet` gives `Sheet2`, ...), for localized UIs. */
	defaultSheetBase?: string;
	/**
	 * Re-fit rows without a custom height after edits that change cell text or formats, as Excel
	 * grows and shrinks such rows (default true). The re-fit undoes together with the edit.
	 */
	autoRowHeight?: boolean;
	/** Text measurement for the row re-fit, in CSS px (default: an estimate from the font size). */
	measureText?: (text: string, font: FontView) => number;
}

/** The editing API every UI drives. Each method is one undo step; `batch` groups several. */
export interface EditSession {
	addCellPicture(sheet: number, at: CellAddress, bytes: Uint8Array, altText?: string): boolean;
	placePictureInCell(sheet: number, index: number): CellAddress | undefined;
	placePictureOverCells(sheet: number, at: CellAddress): number | undefined;
	setCellPictureAltText(sheet: number, at: CellAddress, text: string): boolean;
	readonly workbook: Workbook;
	readonly calc: CalcEngine;
	/** Legacy array formulas intersecting a range, including those anchored outside it. */
	arrayFormulas?(sheet: number, area: CellRange): readonly CellRange[];
	setCellInput(sheet: number, row: number, col: number, text: string): void;
	setCellValue(sheet: number, row: number, col: number, value: CellValue): void;
	setRangeValues(sheet: number, at: CellAddress, values: CellValue[][]): void;
	setRangeFormulas?(
		sheet: number,
		at: CellAddress,
		values: CellValue[][],
		options: import('./range-formulas').RangeFormulaOptions,
	): void;
	clearRange(sheet: number, range: CellRange, what: ClearWhat): void;
	applyStyle(sheet: number, ranges: CellRange[], patch: StylePatch): void;
	setBorders(sheet: number, range: CellRange, preset: BorderPreset, edge?: BorderEdge): void;
	insertRows(sheet: number, at: number, count: number): void;
	deleteRows(sheet: number, at: number, count: number): void;
	insertColumns(sheet: number, at: number, count: number): void;
	deleteColumns(sheet: number, at: number, count: number): void;
	insertCellsShift(sheet: number, range: CellRange, direction: 'down' | 'right'): void;
	/** Shift Up on an active worksheet filter's header can delete the entire row, as in Excel. */
	deleteCellsShift(sheet: number, range: CellRange, direction: 'up' | 'left'): void;
	setColumnWidth(
		sheet: number,
		cols: number[],
		width: number | 'auto',
		measure?: (text: string, style: CellStyle) => number,
	): void;
	setRowHeight(sheet: number, rows: number[], height: number | 'auto'): void;
	setHidden(sheet: number, axis: 'row' | 'col', indices: number[], hidden: boolean): void;
	merge(sheet: number, range: CellRange, mode: MergeMode): void;
	unmerge(sheet: number, range: CellRange): void;
	sort(
		sheet: number,
		range: CellRange,
		keys: import('./sort-keys').SortKey[],
		hasHeader: boolean,
		options?: Pick<import('./sort-keys').SortOptions, 'leftToRight' | 'caseSensitive'>,
	): void;
	fill(sheet: number, source: CellRange, target: CellRange, mode?: FillMode): void;
	/** Data > Flash Fill (Ctrl+E): infers a string transformation from examples and fills empty cells. */
	flashFill(
		sheet: number,
		target: CellAddress | CellRange,
		options?: FlashFillOptions,
	): FlashFillResult;
	copy(sheet: number, range: CellRange): ClipboardPayload;
	/**
	 * Copies several areas as one block (Excel's rule: the areas share their rows or their
	 * columns; they are placed next to each other, gaps dropped). Any other shape throws
	 * "This action won't work on multiple selections."
	 */
	copyAreas(sheet: number, ranges: CellRange[]): ClipboardPayload;
	cut(sheet: number, range: CellRange): ClipboardPayload;
	paste(
		sheet: number,
		at: CellAddress | CellRange,
		payload: ClipboardPayload | string,
		mode?: PasteRequest,
	): CellRange;
	findAll(query: FindQuery): FindMatch[];
	replaceAll(query: FindQuery, replacement: string): number;
	/** Replaces the query in one matched cell; false when the cell no longer matches. */
	replaceOne(query: FindQuery, replacement: string, at: FindMatch): boolean;
	addSheet(name?: string, at?: number): number;
	deleteSheet(index: number): void;
	renameSheet(index: number, name: string): void;
	moveSheet(from: number, to: number): void;
	duplicateSheet(index: number): number;
	setSheetState(index: number, state: SheetState): void;
	setTabColor(index: number, color?: Color): void;
	setFreeze(sheet: number, freeze: FreezePane | undefined): void;
	/** Splits the window (twentieths of a point); removes any frozen pane. Undefined removes the split. */
	setSplit(sheet: number, split: SplitPane | undefined, topLeft?: CellAddress): void;
	setComment(
		sheet: number,
		at: CellAddress,
		text: string | undefined,
		author: string,
		threaded?: boolean,
		/** The @mentions added in `text` (threaded comments), positioned in it. */
		mentions?: readonly CommentMention[],
	): void;
	/** Edits the zero-based reply, preserving its author and timestamp. */
	setCommentReply(
		sheet: number,
		at: CellAddress,
		replyIndex: number,
		text: string,
		mentions?: readonly CommentMention[],
	): void;
	setCommentResolved(sheet: number, at: CellAddress, resolved: boolean): void;
	/** Turns the legacy notes of the workbook (or of `sheet`) into threaded comments; returns the count. */
	convertNotesToComments(sheet?: number): number;
	setHyperlink(sheet: number, range: CellRange, link: Omit<Hyperlink, 'range'> | undefined): void;
	addConditionalFormat(sheet: number, format: ConditionalFormat): void;
	clearConditionalFormats(sheet: number, range?: CellRange): void;
	setDataValidation(sheet: number, validation: DataValidation | undefined, range: CellRange): void;
	setAutoFilter(sheet: number, range: CellRange | undefined): void;
	/** Filters an auto-filter column to display texts in `values` (`''` keeps blanks); undefined clears. */
	filterColumn(sheet: number, col: number, values: string[] | undefined): void;
	/** Sets any criteria (checklist, custom, top 10, dynamic, colour, icon) of an auto-filter column; undefined clears. */
	setFilterCriteria(
		sheet: number,
		col: number,
		criteria: FilterCriteria | undefined,
		tableName?: string,
	): void;
	/** Re-evaluates the auto-filter against the current cell values. */
	reapplyFilter(sheet: number, at?: CellAddress): void;
	/** Data > Advanced Filter: filters a list in place or copies matching (optionally unique) rows. */
	applyAdvancedFilter(sheet: number, options: AdvancedFilterOptions): AdvancedFilterResult;
	/** Sorts the auto-filter (or table) containing `col` by that column, keeping the header. */
	sortByColumn(sheet: number, col: number, descending?: boolean): void;
	createTable(sheet: number, range: CellRange, hasHeader: boolean, styleName?: string): Table;
	setSheetView(sheet: number, patch: Partial<SheetView>): void;
	/**
	 * Sets a sheet's zoom and/or view mode (each view keeps its own zoom). Excel does not undo these
	 * or mark the workbook changed, so this records no history step and emits a `viewOnly` change.
	 */
	setViewState(sheet: number, patch: ViewStatePatch): void;
	/** Replaces the sheet's ignored Error Checking rules (Ignore Error). */
	setIgnoredErrors(sheet: number, list: IgnoredError[]): void;
	setDefinedName(name: DefinedName): void;
	deleteDefinedName(name: string, localSheet?: number): void;
	/** Moves or resizes the picture, chart or shape at `index` of the sheet's drawings. */
	/** Sets source crop insets on an image, with history. */
	/** Applies admitted picture effects while retaining opaque operations. */
	editPictureEffects(
		sheet: number,
		index: number,
		patch: import('../../drawingml/picture-effects').PictureEffectPatch,
	): void;
	setPictureCrop(
		sheet: number,
		index: number,
		crop: import('../../drawingml/picture-crop').DrawingPictureCrop,
	): void;
	addShape(
		sheet: number,
		anchor: DrawingAnchor,
		value: import('./native-shapes').NewDrawingShape,
	): number;
	/** Draw: adds ink over the cells; returns its drawing index. */
	addInk(sheet: number, anchor: DrawingAnchor, ink: import('./ink').NewInk): number;
	/** Draw: replaces the strokes and box of the ink at `index`; no strokes deletes it. */
	setInk(
		sheet: number,
		index: number,
		anchor: DrawingAnchor,
		ink: import('./ink').NewInk,
		/** Edits of one gesture (an eraser stroke) passing the same key are one undo step. */
		gesture?: string,
	): void;
	setTextBoxText(sheet: number, index: number, text: string): void;
	/** Equation index in drawing order, including nested text boxes (see shapeEquationTargets). */
	setShapeEquation(
		sheet: number,
		index: number,
		equation: number,
		value: Required<import('../shape-equations').ShapeEquation>,
	): boolean;
	reorderDrawing(sheet: number, index: number, direction: -1 | 1): number;
	groupDrawings(sheet: number, indices: readonly number[], name: string): number | undefined;
	ungroupDrawing(sheet: number, index: number): number[];
	/** Groups the drawings ungrouped last time again (Arrange > Group > Regroup). */
	regroupDrawings(sheet: number, indices: readonly number[]): number | undefined;
	/** Moves a child of a group one place in the group's drawing order; returns its new path. */
	reorderGroupChild(
		sheet: number,
		index: number,
		path: readonly number[],
		direction: -1 | 1,
	): number[];
	alignDrawings(
		sheet: number,
		indices: readonly number[],
		alignment: import('./arrange-drawings').DrawingAlignment,
	): void;
	flipDrawing(sheet: number, index: number, axis: 'horizontal' | 'vertical'): void;
	setDrawingHidden(sheet: number, index: number, hidden: boolean): void;
	rotateDrawing(sheet: number, index: number, degrees: number): void;
	setDrawingAnchor(sheet: number, index: number, anchor: DrawingAnchor): void;
	/** Formats a worksheet picture or shape in one undo step. */
	formatDrawing(
		sheet: number,
		index: number,
		intent: import('./drawing-format').DrawingFormatIntent,
	): boolean;
	/** Deletes the picture, chart or shape at `index` of the sheet's drawings. */
	deleteDrawing(sheet: number, index: number): void;
	/** Set a button's local procedure name, or clear its assignment with null. */
	assignButtonMacro(sheet: number, index: number, procedure: string | null): void;
	/** Set a local assignment on a form button, chart, picture, shape or connector. */
	assignDrawingMacro(sheet: number, index: number, procedure: string | null): void;
	/** Stage qualified button and drawing references, including history. Commit
	 * immediately after a synchronous VBA module rename succeeds. */
	prepareButtonMacroRename(
		module: string,
		newName: string,
		procedures: readonly string[],
	): () => void;
	/** Attach document modules after the VBA editor creates the workbook's first project. */
	bindNewVbaProject(): void;
	/** Reattach edited document modules to blank tabs when undo is unavailable. */
	recoverWorksheetModules?(): number;
	/** Insert a local 3D model or Office document; returns its drawing index. */
	insertLocalObject(sheet: number, input: import('./local-object').LocalObjectInsertion): number;
	addWordArt(
		sheet: number,
		anchor: DrawingAnchor,
		value: import('../../drawingml/word-art').WordArtText,
	): number;
	editWordArt(
		sheet: number,
		index: number,
		value: import('../../drawingml/word-art').WordArtText,
	): void;
	/** Applies a SmartArt Design or text pane command to the SmartArt at `index` (one undo step). */
	editSmartArt(sheet: number, index: number, edit: DiagramNodeEdit): SmartArtEditResult;
	formatSmartArt(sheet: number, index: number, change: DiagramFormatChange): boolean;
	/** SmartArt Design > Change Layout; false when the diagram already uses the layout. */
	changeSmartArtLayout(sheet: number, index: number, change: SmartArtLayoutChange): boolean;
	/** Insert > SmartArt; returns the new drawing's index. */
	insertSmartArt(sheet: number, insertion: SmartArtInsertion): number;
	/** Creates a worksheet-range PivotTable and its cached output. */
	createPivotTable(sheet: number, destination: CellAddress, options: PivotTableOptions): string;
	/** Refreshes cached records and output; an optional patch reconfigures fields. */
	refreshPivotTable(sheet: number, name: string, patch?: PivotTablePatch): void;
	/** Rebuilds the report from its existing cache without reading its source cells. */
	updatePivotTable(sheet: number, name: string, patch: Omit<PivotTablePatch, 'source'>): void;
	/** Refreshes editable PivotTables together in one undo step. */
	refreshAllPivotTables(): void;
	/** Inserts a clustered column chart linked to a worksheet PivotTable. */
	addPivotChart(sheet: number, pivotSheet: number, name: string, anchor: DrawingAnchor): number;
	/** Show or hide one kind of PivotChart button, or all kinds when the role is omitted. */
	showPivotChartButtons(
		sheet: number,
		index: number,
		visible: boolean,
		role?: PivotChartButton,
	): void;
	/** Removes the PivotTable and its output cells as one undo step. */
	deletePivotTable(sheet: number, name: string): void;
	/** Filters a slicer's table column or PivotTable field to the item keys (null: all items). */
	setSlicerSelection(cache: string, keys: readonly string[] | null): void;
	/**
	 * Report Connections: connects a PivotTable slicer to exactly these PivotTables (sheet index
	 * and name) on its pivot cache; the selection applies to new ones and leaves the others.
	 */
	setSlicerConnections(cache: string, pivots: readonly SlicerConnectionRef[]): void;
	/** Changes a slicer's caption, style, columns, button height or sort order. */
	updateSlicer(name: string, patch: SlicerPatch): void;
	/** Inserts a slicer for a table column or PivotTable field; returns the slicer's name. */
	insertSlicer(sheet: number, source: SlicerSourceRef): string;
	/** Deletes a slicer (and its cache when unused). */
	deleteSlicer(name: string): void;
	/** Filters a timeline's PivotTable to an ISO date range (null: every date). */
	setTimelineSelection(cache: string, selection: TimelineSelection | null): void;
	/** Changes a timeline's caption, time level or visible parts. */
	updateTimeline(name: string, patch: TimelinePatch): void;
	/** Inserts a timeline for a date field of a PivotTable; returns the timeline's name. */
	insertTimeline(sheet: number, source: { pivot: string; field: string }): string;
	/** Deletes a timeline (and its cache). */
	deleteTimeline(name: string): void;
	/** Creates a group, mapping data rows or columns to a one-dimensional location range. */
	createSparklineGroup(
		sheet: number,
		source: string,
		locations: CellRange,
		patch?: SparklineGroupPatch,
	): void;
	/** Settings affect each group containing a selected sparkline. */
	setSparklineGroups(sheet: number, ranges: CellRange[], patch: SparklineGroupPatch): void;
	/** A continuous date vector, or empty to return to a general axis. */
	setSparklineDateRange(sheet: number, ranges: CellRange[], source?: string): void;
	/** Clears selected hosts, or their whole groups. Cell contents remain. */
	deleteSparklines(sheet: number, ranges: CellRange[], wholeGroups?: boolean): void;
	/** Merges the sparkline groups the ranges touch into the first one; returns the groups merged. */
	groupSparklines(sheet: number, ranges: CellRange[]): number;
	/** Gives every sparkline of the touched groups a group of its own; returns the groups made. */
	ungroupSparklines(sheet: number, ranges: CellRange[]): number;
	/** Adds a chart drawn from the model; returns its index in the sheet's drawings. */
	addChart(sheet: number, chart: Omit<ChartObject, 'kind'>): number;
	/** Edits the chart at `index` of the sheet's drawings through its summary fields. */
	updateChart(sheet: number, index: number, patch: ChartPatch): void;
	/** Applies a `chart/edit` intent (a Format pane edit) to the chart at `index`. */
	editChart(sheet: number, index: number, intent: ChartEditIntent): void;
	/** Extended chart operation with atomic source-cell synchronization and history. */
	editChartEx(sheet: number, index: number, operation: (space: ChartExSpace) => ChartExSpace): void;
	/** Inserts an extended chart (`buildChartEx`); returns its drawing index. */
	addChartEx(
		sheet: number,
		chart: UnsupportedDrawingObject & { chartExSpace: ChartExSpace },
	): number;
	/** Inserts a picture (bytes stored as a new media part) and returns it. */
	addImage(
		sheet: number,
		bytes: Uint8Array,
		contentType: string,
		anchor: DrawingAnchor,
		name?: string,
		svg?: Uint8Array,
	): ImageObject;
	/** Replaces the conditional format at `index` (Rules Manager > Edit Rule). */
	replaceConditionalFormat(sheet: number, index: number, format: ConditionalFormat): void;
	/** Removes the conditional format at `index` (Rules Manager > Delete Rule). */
	removeConditionalFormat(sheet: number, index: number): void;
	/** Gives a rule a new priority (1 is evaluated first); every rule is renumbered 1..n. */
	setConditionalRulePriority(
		sheet: number,
		formatIndex: number,
		ruleIndex: number,
		priority: number,
	): void;
	/** Moves a rule one step up or down in the evaluation order. */
	moveConditionalRule(
		sheet: number,
		formatIndex: number,
		ruleIndex: number,
		direction: 'up' | 'down',
	): void;
	/**
	 * Updates a table (by index in `sheet.tables` or by name): style options, name (structured
	 * references follow), header and totals rows, columns and range.
	 */
	updateTable(sheet: number, table: TableRef, patch: TablePatch): void;
	/** Resizes a table; its header row must stay on the same row. */
	resizeTable(sheet: number, table: TableRef, range: CellRange): void;
	/** Converts a table to a plain range; structured references become absolute A1 references. */
	convertTableToRange(sheet: number, table: TableRef): void;
	/** Applies a named cell style (built-in such as `Good`, or one the workbook defines). */
	applyCellStyle(sheet: number, ranges: CellRange[], name: string): void;
	/** Sets the worksheet's background picture, or removes it when undefined. */
	setSheetBackground(
		sheet: number,
		image: { bytes: Uint8Array; contentType: string } | undefined,
	): void;
	/** Patches the page setup; `undefined` entries clear a setting. */
	setPageSetup(sheet: number, patch: { [K in keyof PageSetup]?: PageSetup[K] | undefined }): void;
	setPageBreak(sheet: number, axis: 'row' | 'col', before: number, present?: boolean): void;
	resetPageBreaks(sheet: number): void;
	setPrintTitles(
		sheet: number,
		patch: {
			rows?: import('../layout/print-titles').PrintTitleSpan | undefined;
			columns?: import('../layout/print-titles').PrintTitleSpan | undefined;
		},
	): void;
	/** Patches the print options (gridlines, headings, centring); false clears one. */
	setPrintOptions(sheet: number, patch: Partial<PrintOptions>): void;
	/**
	 * Protects a sheet (`undefined` unprotects). A non-empty `password` stores its legacy hash and
	 * drops the modern one, `''` removes both; unprotecting with a wrong password throws.
	 */
	setSheetProtection(
		sheet: number,
		protection: SheetProtection | undefined,
		password?: string,
	): void;
	/** Locks or unlocks the workbook structure, optionally with a password (checked on unlock). */
	setWorkbookProtection(locked: boolean, password?: string): void;
	/** Raises the outline level of rows `from`..`to` (inclusive). */
	groupRows(sheet: number, from: number, to: number): void;
	ungroupRows(sheet: number, from: number, to: number): void;
	/** Raises the outline level of columns `from`..`to` (inclusive). */
	groupColumns(sheet: number, from: number, to: number): void;
	ungroupColumns(sheet: number, from: number, to: number): void;
	/** The sheet's standard column width in characters; undefined restores Excel's default. */
	setDefaultColumnWidth(sheet: number, width: number | undefined): void;
	/** Removes rows whose `columns` (absolute; empty = all) repeat an earlier row's display text. */
	removeDuplicates(
		sheet: number,
		range: CellRange,
		columns: number[],
		hasHeader: boolean,
	): { removed: number; remaining: number };
	/** Data > Subtotal: groups rows by a column, inserts SUBTOTAL rows and Grand Total, and sets row outline levels. */
	applySubtotal(sheet: number, range: CellRange, options: SubtotalOptions): SubtotalResult;
	/** Data > Subtotal > Remove All: removes subtotal rows in `range` and clears row outline levels. */
	removeSubtotals(sheet: number, range: CellRange, hasHeader?: boolean): RemoveSubtotalsResult;
	/** Data > Consolidate: aggregates multiple source ranges into `destination` by position or category labels. */
	consolidate(
		sheet: number,
		destination: CellAddress,
		sources: readonly ConsolidateSource[],
		options: ConsolidateOptions,
	): ConsolidateResult;
	/**
	 * Goal Seek: changes `changing` until `target` (a formula) equals `goal`, honouring the
	 * workbook's iteration settings. One undo step; undo it to cancel. Throws when the request is
	 * not valid (see `checkGoalSeek`).
	 */
	goalSeek(request: GoalSeekRequest): GoalSeekResult;
	/** Turns a selection into a what-if data table `{=TABLE()}` and computes it. */
	createDataTable(sheet: number, request: DataTableRequest): void;
	/** Scenario Manager: adds a scenario recording the changing cells; returns its index. */
	addScenario(sheet: number, draft: ScenarioDraft): number;
	editScenario(sheet: number, index: number, draft: ScenarioDraft): void;
	deleteScenario(sheet: number, index: number): void;
	/** Writes a scenario's values into its changing cells. */
	showScenario(sheet: number, index: number): void;
	/**
	 * View > Custom Views: saves the current look of every sheet under a name (replacing a view of
	 * that name) and returns its guid. Refused when the workbook has tables, as in Excel.
	 */
	addCustomView(draft: CustomViewDraft): string;
	/** Capture current filters, or rename a view by id. Replacing filters is explicit. */
	saveNamedSheetView(sheet: number, name: string, id?: string, replaceFilters?: boolean): string;
	/** Omit the id to return to the sheet's Default filters. */
	showNamedSheetView(sheet: number, id?: string): void;
	deleteNamedSheetView(sheet: number, id: string): void;
	/** Applies a saved view to every sheet that recorded it. */
	showCustomView(guid: string): void;
	deleteCustomView(guid: string): void;
	/** Appends the scenarios of another sheet (renaming taken names); returns how many were added. */
	mergeScenarios(sheet: number, from: number): number;
	/** Automatic or manual calculation (saved with the workbook). */
	setCalcMode(mode: 'auto' | 'manual'): void;
	/** Sets the workbook's formula editor and grid reference style. */
	setReferenceStyle(mode: ReferenceStyle): void;
	/**
	 * Changes document properties (File > Info): a value sets a core, extended or custom field,
	 * `null` clears it; `custom` replaces the whole list. One undo step; returns whether anything
	 * changed.
	 */
	setDocumentProperties(patch: DocumentPropertiesPatch): boolean;
	/**
	 * Changes the workbook theme's colour palette and/or scheme fonts as one undo step.
	 * Returns whether anything changed.
	 */
	setTheme(patch: ThemePatch, label?: string): boolean;
	/** `setCalcMode(enabled ? 'auto' : 'manual')`. */
	setAutoRecalc(enabled: boolean): void;
	/**
	 * Whether edits recalculate: false when the session was created with `recalc: false` (which
	 * always wins) or the workbook is in manual calculation mode.
	 */
	autoRecalc(): boolean;
	/**
	 * Calculate Now (F9), not an undo step: recalculates the formulas changed since the last
	 * calculation (edits made in manual mode, structural edits) with their dependents and the
	 * volatile functions. The first calculation of a session, a change of the iteration settings
	 * and structural edits the graph could not follow recalculate everything. `full` always does
	 * (Ctrl+Alt+F9: every formula, with the dependency graph rebuilt).
	 */
	calculateNow(options?: { full?: boolean }): void;
	/**
	 * Builds the formula dependency graph ahead of the first edit, so that edit does not wait
	 * for every formula to be parsed. Call it repeatedly from idle time: each call works until
	 * `timeRemaining()` (milliseconds left, as `requestIdleCallback`'s deadline reports them)
	 * reaches zero and returns true once the graph is ready. Without `timeRemaining` it finishes
	 * in one call. Edits made before it is done stay correct: they finish the remaining work
	 * first. A no-op (true) when edits do not recalculate.
	 */
	prepareCalculation(options?: { timeRemaining?: () => number }): boolean;
	/**
	 * Recalculates the formulas of one sheet and their dependents (Shift+F9). After structural
	 * edits made in manual mode that the dependency graph could not follow (sheets added, deleted
	 * or moved, cells inserted or deleted, ...) the whole workbook is recalculated instead.
	 */
	calculateSheet(sheet: number): void;
	/** Validates `value` against the cell's data validation, using this session's calc engine. */
	validate(sheet: number, row: number, col: number, value: CellValue): ValidationResult;
	batch(label: string, fn: () => void): void;
	undo(): boolean;
	redo(): boolean;
	canUndo(): boolean;
	canRedo(): boolean;
	undoLabel(): string | undefined;
	redoLabel(): string | undefined;
	onChange(listener: (change: WorkbookChange) => void): () => void;
	/**
	 * Applies a change that did not start here (a collaborator's edit, a shared undo): `apply`
	 * mutates the workbook and describes what it touched (or returns undefined when nothing
	 * changed). It is recalculated and announced to listeners with `external: true`, but not
	 * recorded in the undo history, so a session bound to a shared document undoes through its
	 * binding. Throws inside a batch.
	 */
	applyExternal(apply: () => ExternalChange | undefined): boolean;
}
