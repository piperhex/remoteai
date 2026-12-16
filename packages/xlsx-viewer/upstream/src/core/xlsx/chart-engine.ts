// Excel reads, edits and writes charts with the shared chart engine, which a workbook without a
// chart never downloads. The engine is one kit (`chart-kit.ts`) that the light modules call
// through `xlsxChartKit()`; everything that may meet a chart waits for it first: `loadXlsx` when
// the package has a chart part, `saveXlsx` when the workbook or its source has a chart, and the
// editor before it inserts, pastes or receives one. The editor's grid paints with its own
// on-demand painter: a chart met before it has loaded is drawn as its frame, and painted once it
// has.
//
// The published entries whose synchronous APIs add or draw charts import the kit statically
// (`xlsx-engine-inline` in tsup.config.ts), so there it is registered with the bundle and those
// APIs work at once, as before.
import type { Workbook } from './model';
import type { XlsxChartKit } from './chart-kit';
import { engine } from './engine-registry';
import { chartEngineState as state } from './engine-state';
import { forEachChart } from './drawing-charts';

export type { XlsxChartKit } from './chart-kit';

const chartEngine = engine(
	state,
	() => import('./chart-kit').then(({ XLSX_CHART_KIT }) => XLSX_CHART_KIT),
	'The Excel chart engine has not loaded (await loadXlsxChartEngine()).',
);

/** Loads the chart engine once; a failed load is retried by the next call. */
export const loadXlsxChartEngine: () => Promise<void> = chartEngine.load;

/** Whether the chart engine has loaded (charts read, edit, save and paint synchronously). */
export const xlsxChartEngineReady: () => boolean = chartEngine.ready;

/** Calls `listener` once the engine has loaded; returns the unsubscribe function. */
export const onXlsxChartEngine: (listener: () => void) => () => void = chartEngine.on;

/**
 * The loaded chart engine. Only code that has met a chart calls this, and a chart is only in a
 * workbook once the engine has loaded (see the head of this module), so a missing engine is a bug.
 */
export const xlsxChartKit: () => XlsxChartKit = chartEngine.kit;

/** The engine when it has loaded, else undefined (and the load is started). */
export const loadedXlsxChartKit: () => XlsxChartKit | undefined = chartEngine.loaded;

/** A chart or chart relationship in a package's relationship parts. */
const CHART_RELATIONSHIP = /\/relationships\/chart(?:Ex)?["']/;

/** Whether a package (its part names and a text reader) relates any chart part. */
export function packageHasCharts(
	names: Iterable<string>,
	text: (name: string) => string | undefined,
): boolean {
	for (const name of names)
		if (name.endsWith('.rels') && CHART_RELATIONSHIP.test(text(name) ?? '')) return true;
	return false;
}

/** Whether any sheet of `workbook` holds a chart (an extended one, a group member) */
export function workbookHasCharts(workbook: Workbook): boolean {
	for (const sheet of workbook.sheets) {
		let found = false;
		forEachChart(sheet.drawings, () => (found = true));
		if (found) return true;
		if (sheet.drawings.some((d) => d.kind === 'unsupported' && (d.chartExSpace || d.chartEx)))
			return true;
	}
	return false;
}

const decoder = new TextDecoder();

/**
 * Loads the engine when `workbook` holds a chart, or its source package had one (saving drops or
 * keeps those parts with the chart writer). A workbook without either loads nothing.
 */
export async function prepareXlsxChartEngine(workbook: Workbook): Promise<void> {
	if (state.kit) return;
	const parts = workbook.source?.parts;
	const sourceCharts =
		!!parts &&
		packageHasCharts(parts.keys(), (name) => {
			const bytes = parts.get(name);
			return bytes ? decoder.decode(bytes) : undefined;
		});
	if (sourceCharts || workbookHasCharts(workbook)) await loadXlsxChartEngine();
}

/**
 * The engine when `workbook` holds a chart, else undefined: the chart side of an edit to a
 * workbook without a chart (a sheet copy, a PivotTable refresh) has nothing to do.
 */
export function chartKitFor(workbook: Workbook): XlsxChartKit | undefined {
	return workbookHasCharts(workbook) ? xlsxChartKit() : undefined;
}
