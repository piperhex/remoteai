// Format-neutral chart edit operations over `ChartSpace` (docs/shared/agnostic-core-plan.md, chart step
// C1): pure functions that return a new model, shared by the PowerPoint, Word, Excel and Visio
// editors. Each module records which product's semantics its operations follow.
export * from './draft';
export * from './paint';
export * from './gradient';
export * from './title';
export * from './title-runs';
export * from './legend-labels';
export * from './label-range';
export * from './axes';
export * from './series';
export * from './series-rows';
export * from './series-data';
export * from './series-vectors';
export * from './type';
export * from './type-axes';
export {
	GROUP_FIELDS as CHART_GROUP_FIELDS,
	groupHasAxes as chartGroupHasAxes,
	stripSeriesForKind as chartSeriesForKind,
} from './type-schema';
export * from './fill';
export * from './style';
export * from './quick-layout';
export * from './target';
export * from './target-paint';
export * from './group-options';
export * from './group-subtype';
export * from './group-flags';
export * from './part-settings';
export * from './filtered-series';
export * from './intent';
export * from './data-sheet';
export * from './new-chart';
export * from './chartex';
export * from './chartex-data';

export * from './chartex-structure';
export * from './chartex-sheet';
export * from './chartex-intent';
export * from './chartex-style';
export * from './chartex-axis';
export * from './chartex-point-label';
export * from './chartex-labels';
export * from './chartex-family';
export * from './chartex-region-map';
export * from './chartex-defaults';
export * from './analysis';
export * from './error-bar-source';
export * from './marker';
export * from './effects';
export * from './text';
export * from './three-d';
export * from './secondary-axis';
export * from './line-options';
export * from './pattern';
export * from './picture';
export * from './appearance-types';
export * from './format-values';
export * from './chartex-action';
export * from './text-validation';
export * from './apply-appearance';
export * from './layout';
export * from './legend-entries';
export * from './shape-properties';
export * from './point-label';
export * from './chrome';
export * from './label-format';
export * from './series-options';
export * from './series-axis';
export * from './series-type';
export * from './group-decorations';
export * from './axis-label';
export * from './shape-format';
