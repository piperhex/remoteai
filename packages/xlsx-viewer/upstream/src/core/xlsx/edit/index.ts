export { createEditSession } from './session';
export { drawingMacro } from './drawing-macros';
export { groupDrawingMacros } from './group-macros';
export {
	DEFAULT_VALIDATION_MESSAGE,
	listValidationOptions,
	validateCellInput,
	validationAt,
	type ValidationOptions,
} from './validation';
export { compareCellValues, type SortKey, type SortOptions } from './sort';
export { savedSortAt } from './sort-reapply';
export { sortChoices, type SortChoices } from './sort-choices';
export { BUILT_IN_SORT_LISTS, formatSortList, parseSortList } from '../sort-lists';
export { detectSeries, type SeriesGenerator, type SeriesStep } from './fill-series';
export { parseTsv, toTsv } from './clipboard-text';
export { parseHtmlTable } from './clipboard-html-parse';
export { toHtml } from './clipboard-html';
export { cellsFromText } from './clipboard';
export { CUT_MULTIPLE, MULTIPLE_SELECTIONS, areaLayout, pasteAreas } from './clipboard-areas';
export { resolvePasteOptions } from './paste-options';
export { currentRegion } from './filter';
export { mergeWouldDiscard } from './merge';
export { bandShiftAllowed, bandShiftUnmerges } from './cell-shift';
export { queryPattern, replaceText } from './find';
export { findRangeCell, type RangeSearch } from './range-search';
export { cellInputText, formulaBarText, numberInputText } from './input-text';
export { correctCellInput, isProofableCellInput } from './input-proofing';
export { presetEdges } from './borders';
export {
	parseBreakPositions,
	splitDelimited,
	splitFixedWidth,
	type SplitOptions,
} from './text-columns';
export { validateDefinedName } from './view';
export { uniqueHeaders } from './tables';
export { IMAGE_EXTENSIONS, newMediaPart } from './images';
export { chartSpaceOf, type ChartPatch } from './charts';
export { workbookChartRangeNumbers } from './chart-range-numbers';
export type { LocalObjectInsertion } from './local-object';
export type { SmartArtEditResult, SmartArtInsertion, SmartArtLayoutChange } from './smart-art';
export { validateTableName, type TablePatch, type TableRef } from './table-edits';
export { autoGrowRows, rowsToRefit } from './row-autofit';
export {
	legacyPasswordHash,
	modernPasswordHash,
	verifySheetPassword,
	verifySheetPasswordAsync,
	verifyWorkbookPassword,
} from './protection';
export { MAX_OUTLINE_LEVEL } from './outline';
export { selectedSparklineGroups, type SparklineGroupPatch } from './sparklines';
export type { RemoveDuplicatesResult } from './duplicates';
export {
	resolveSubtotalFunction,
	type SubtotalFunction,
	type SubtotalFunctionCode,
	type SubtotalFunctionInput,
	type SubtotalFunctionMeta,
} from './subtotal-fn';
export {
	applySubtotal,
	removeSubtotals,
	type RemoveSubtotalsResult,
	type SubtotalOptions,
	type SubtotalResult,
} from './subtotal';
export {
	consolidateRanges,
	type ConsolidateOptions,
	type ConsolidateResult,
	type ConsolidateSource,
} from './consolidate';
export { flashFill, type FlashFillOptions, type FlashFillResult } from './flash-fill';
export {
	applyAdvancedFilter,
	type AdvancedFilterAction,
	type AdvancedFilterOptions,
	type AdvancedFilterResult,
} from './advanced-filter';
export {
	calcModeOf,
	calculateOnOpen,
	needsCalculationOnOpen,
	type CalcMode,
	type OpenCalculation,
	type OpenCalculationLimits,
} from './calc-mode';
export {
	applyCalculatedCells,
	calculateOnOpenCells,
	type CalculatedCells,
	type CalculatedSheet,
} from './calc-results';
export type { DocumentPropertiesPatch } from './doc-properties';
export type { ThemePatch } from './theme';
export type { ExternalChange } from './external';
export { shiftRange, shiftSpan, subtractRange, type Axis, type AxisShift } from './range-math';
export type {
	BorderPreset,
	ClearWhat,
	ClipboardCell,
	ClipboardCells,
	ClipboardPayload,
	EditSession,
	EditSessionOptions,
	FindMatch,
	FindQuery,
	FillMode,
	MergeMode,
	PasteMode,
	PasteOptions,
	PasteOperation,
	PasteRequest,
	ValidationFailure,
	ValidationResult,
	WorkbookChange,
	WorkbookChangeKind,
} from './types';
export * from './chart-colors';
export * from './chart-design';
export * from './chart-element-fill';
export {
	chartSeriesGradientPatch,
	chartGradientStopTransparency,
	type ChartGradientEdit,
} from './chart-series-gradient';
export { chartShapeStyleFormat } from './chart-shape-style';
export {
	chartSeriesFillPatch,
	chartSeriesSolidFillPatch,
	chartDrawingColor,
} from './chart-series-fill';
export {
	chartSeriesSolidColor,
	chartSeriesTransparency,
	chartSeriesTransparencyPatch,
} from './chart-series-transparency';
export {
	checkGoalSeek,
	goalSeekMessage,
	goalSeekSettings,
	type GoalSeekProblem,
	type GoalSeekRequest,
	type GoalSeekResult,
} from './goal-seek';
export {
	DEFAULT_GOAL_ITERATIONS,
	DEFAULT_GOAL_MAX_CHANGE,
	solveGoal,
	type GoalSolution,
	type GoalSolverOptions,
} from './goal-solver';
export {
	checkDataTable,
	cutsDataTable,
	dataTableAt,
	dataTableFormula,
	dataTableFormulaText,
	dataTableMessage,
	parseInputCell,
	DATA_TABLE_PART_ERROR,
	refreshDataTables,
	type DataTableProblem,
	type DataTableRequest,
} from './data-table';
export {
	expandCells,
	MAX_SCENARIO_CELLS,
	previewScenario,
	scenarioAddresses,
	scenarioMessage,
	scenariosOf,
	type ScenarioDraft,
} from './scenarios';
export {
	customViewMessage,
	customViewsOf,
	type CustomViewDraft,
	type CustomViewProblem,
} from './custom-views';
export { displayText } from '../display-text';
export {
	MAX_COMMENT_MENTIONS,
	commentMentionSpans,
	moveSpans,
	sanitizeMentions,
	shiftMentions,
	type CommentMentionSpan,
} from './comment-mentions';
