// Excel's chart UI (`chart-ui-kit.ts`) and the core chart engine, loaded together on first use: a
// workbook without a chart never downloads either. Callers that must stay synchronous (the ribbon's
// gallery state) read `loadedChartUiKit()` and, while it is undefined, start the load and paint
// again once it resolves. Anything that inserts a chart awaits `loadChartUiKit()` first.
import { loadXlsxChartEngine } from 'ooxml-core/xlsx';

export type ChartUiKit = typeof import('./chart-ui-kit');

let kit: ChartUiKit | undefined;
let loading: Promise<ChartUiKit> | undefined;

/** The chart UI when it and the chart engine have loaded, else undefined. */
export const loadedChartUiKit = (): ChartUiKit | undefined => kit;

/** Loads the chart UI and the chart engine once; a failed load is retried by the next call. */
export function loadChartUiKit(): Promise<ChartUiKit> {
	loading ??= Promise.all([import('./chart-ui-kit'), loadXlsxChartEngine()]).then(
		([module]) => (kit = module),
		(error: unknown) => {
			loading = undefined;
			throw error;
		},
	);
	return loading;
}
