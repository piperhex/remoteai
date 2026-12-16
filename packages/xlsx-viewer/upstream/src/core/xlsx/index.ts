// SpreadsheetML (.xlsx/.xlsm): the workbook model, package reader and writer, formula engine,
// number formats, editing commands and the DOM-free grid layout the Excel viewer paints.
// Legacy .xls and CSV loading live in the `xlsx/load` subpath so this entry never pulls in ole2.
export * from './model';
export type {
	CellPicture,
	EmbeddedCellPicture,
	LinkedDataCard,
	LinkedDataTypeProvider,
	RichValueRecord,
	RichValueStore,
} from './rich-values';
export { MAX_SHARED_CELL_PICTURE_BYTES } from './rich-values';
export { drawingSchemeColors } from './drawing-theme';
export { shapeEquationTargets } from './shape-equations';
export * from './address';
export { formatR1C1Address, parseR1C1Range } from './address-r1c1';
export * from './cells';
export * from './workbook';
export {
	addedWorksheetModules,
	bindWorksheetModules,
	hasDetachedSheetModule,
	hasDetachedVbaEdits,
	recoverableWorksheetModules,
	requiresMacroCopy,
	workbookDocumentModules,
	workbookModulePlan,
	worksheetBindingKey,
	worksheetModulePlan,
} from './document-modules';
export * from './theme-presets';
export * from './styles';
export * from './cell-styles';
export * from './time-period';
export * from './filter-menu';
export { tableAutoFilter, tableFilterBounds } from './slicer/table-filter';
export { compileAutoFilter, rowMatchesFilter } from './filter-criteria';
export type { FilterEvalOptions } from './filter-criteria';
export * from './numfmt/index';
export * from './formula/index';
export * from './read/index';
export * from './write/index';
export * from './edit/index';
export * from './layout/index';
export * from './pivot/index';
export * from './slicer/index';
export * from './compare/index';
export * from './audit/index';
export * from './proofing/index';
export {
	loadXlsxChartEngine,
	loadedXlsxChartKit,
	onXlsxChartEngine,
	prepareXlsxChartEngine,
	workbookHasCharts,
	xlsxChartEngineReady,
	xlsxChartKit,
	type XlsxChartKit,
} from './chart-engine';
export {
	currentXlsxGeometryKit,
	drawingNeedsGeometry,
	loadXlsxGeometryEngine,
	loadedXlsxGeometryKit,
	onXlsxGeometryEngine,
	prepareXlsxGeometryEngine,
	type XlsxGeometryKit,
} from './geometry-engine';
export {
	currentXlsxShapePaintKit,
	loadXlsxShapePaintEngine,
	onXlsxShapePaintEngine,
} from './layout/shape-paint-engine';
export {
	loadXlsxSmartArtEngine,
	prepareXlsxSmartArtEngine,
	type XlsxSmartArtKit,
} from './smart-art-engine';
export * from './embedded-chart-space';
export * from './embedded-chart-ex-space';

export { xlsxChartExDataSheet } from './edit/chart-ex';
