// Excel's grid draws charts with the shared chart painter (`chart-paint.ts`), which a workbook
// without a chart never downloads. It loads with the core's chart engine before the editor shows a
// workbook with a chart (`prepareChartPainter`), and otherwise when the grid first meets one (a
// collaborator's insert), which shows the chart's labelled frame until it has and paints again.
import { loadXlsxChartEngine, workbookHasCharts, type Workbook } from 'ooxml-core/xlsx';

export type ChartPainter = typeof import('./chart-paint');

let painter: ChartPainter | undefined;
let loading: Promise<ChartPainter> | undefined;

/** The chart painter when it and the chart engine have loaded, else undefined. */
export const loadedChartPainter = (): ChartPainter | undefined => painter;

/** Loads the chart painter and the chart engine once; a failed load is retried by the next call. */
export function loadChartPainter(): Promise<ChartPainter> {
	loading ??= Promise.all([import('./chart-paint'), loadXlsxChartEngine()]).then(
		([module]) => (painter = module),
		(error: unknown) => {
			loading = undefined;
			throw error;
		},
	);
	return loading;
}

/** Loads the chart painter when `workbook` has a chart; undefined when there is nothing to wait for. */
export function prepareChartPainter(workbook: Workbook): Promise<ChartPainter> | undefined {
	return painter || !workbookHasCharts(workbook) ? undefined : loadChartPainter();
}
