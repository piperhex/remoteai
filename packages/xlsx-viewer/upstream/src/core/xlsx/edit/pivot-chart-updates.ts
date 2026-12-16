// Chart replacements a PivotTable edit computed (`pivot-charts.ts`, with the chart engine), applied
// inside the edit's undo step. Light: a workbook without a chart never computes any.
import type { ChartObject, Workbook } from '../model';
import { sheetAt } from './context';

/** Chart objects to replace, per sheet index. */
export type PivotChartUpdates = Map<number, Map<ChartObject, ChartObject>>;

export function applyPivotChartUpdates(workbook: Workbook, updates?: PivotChartUpdates): void {
	for (const [index, replacements] of updates ?? []) {
		const host = sheetAt(workbook, index);
		host.drawings = host.drawings.map((drawing) =>
			drawing.kind === 'chart' ? (replacements.get(drawing) ?? drawing) : drawing,
		);
	}
}
