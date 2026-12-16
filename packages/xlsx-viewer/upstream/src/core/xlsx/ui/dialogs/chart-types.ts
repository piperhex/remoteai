// The chart types Insert Chart offers, named apart from the chart builders (`grid-chart.ts`) so
// the ribbon can list them without the chart engine.
import type { ChartType } from '../../model';

/** The chart types Insert Chart offers, in Office's order, with their English names. */
export const INSERT_CHART_TYPES: ReadonlyArray<readonly [type: ChartType, label: string]> = [
	['column', 'Column'],
	['line', 'Line'],
	['pie', 'Pie'],
	['bar', 'Bar'],
	['area', 'Area'],
	['scatter', 'Scatter'],
	['doughnut', 'Doughnut'],
	['radar', 'Radar'],
];

/** The types whose bars can be stacked (Insert Chart shows a Grouping choice for these). */
export const GROUPED_CHART_TYPES: readonly ChartType[] = ['column', 'bar'];
