export { findErrorsInRange } from '../audit/error-check';
export {
	canGroupDrawings,
	canRegroupDrawings,
	canUngroupDrawing,
	nextGroupName,
} from '../edit/group-drawings';
export { drawingHasChart, drawingHasSharedMember } from '../edit/group-tree';
export { sharedPictureAccepted } from '../shared-picture';
export { canReorderGroupChild, type GroupPath } from '../edit/group-order';
export {
	canHideDrawing,
	canRotateDrawing,
	drawingHidden,
	type DrawingAlignment,
} from '../edit/arrange-drawings';
export * from './audit-state';
export * from './backstage/templates';
export * from './commands';
export * from './customization';
export * from './commands/alignment';
export * from './commands/cells';
export * from './commands/cf-presets';
export * from './commands/clipboard';
export * from './commands/contextual';
export * from './commands/data';
export * from './commands/connections';
export * from './commands/what-if';
export * from './commands/editing';
export * from './commands/font';
export * from './commands/formulas';
export * from './commands/icons';
export * from './commands/number';
export * from './commands/page-layout';
export * from './commands/page-breaks';
export * from './commands/select-special';
export * from './commands/slicers';
export * from './commands/sort-filter';
export * from './commands/style-presets';
export * from './commands/util';
export * from './context-menu/items';
export * from './context';
export * from './dialogs';
export * from './dialogs/format-cells/number-categories';
export * from './dialogs/format-cells/types';
export * from './dialogs/insert-chart-model';
export * from './dialogs/insert-chart-ex-model';
export * from './dialogs/forecast-sheet';
export * from './dialogs/scenario-summary';
export * from './dialogs/grid-chart';
export * from './dirty-state';
export * from './formula-bar/name-resolve';
export * from './grid/cell-items';
export * from './grid/cell-paint';
export * from './grid/edit-bridge';
export * from './grid/geometry';
export * from './grid/icon-sets';
export * from './grid/number-fit';
export * from './grid/selection-ops';
export * from './grid/view-cache';
export * from './localization';
export * from './ribbon/icon-paths';
export * from './ribbon/parts';
export * from './ribbon/tab-api';
export * from './ribbon/tabs/review-view';
export * from './ribbon/tabs/theme-palette';
export { loadThemeEffectItems, themeEffectItems } from './ribbon/tabs/theme-effects';
export * from './ribbon/tell-me';
export * from './selection';
export * from './theme/css-vars';
export * from './theme/defaults';
export * from './theme/element';
export * from './theme/types';
export { selectionFormatting } from './selection-format';
export { formatCellsState, FORMAT_CELLS_SAMPLE } from './format-cells-state';
export type { FormatAspect, FormatCellsState } from './format-cells-state';
export { orderFrom, stepMatch } from './find-order';
export {
	replaceAllValidated,
	replaceOneValidated,
	validateReplacements,
	type RefusedReplacement,
	type ReplaceOptions,
	type ValidatedMatches,
} from './replace-validation';
export * from './commands/data-edit-block';
