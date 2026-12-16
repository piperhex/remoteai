// The chart elements whose background fill the Format pane edits (`chart-element-fill.ts`), named
// apart from the editing code so the grid can hit-test them without the chart engine.

export const CHART_FILL_PARTS = ['chartArea', 'plotArea', 'title', 'legend'] as const;
export type ChartFillPart = (typeof CHART_FILL_PARTS)[number];
