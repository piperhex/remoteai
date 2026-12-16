import type { ChartDataSource } from '../../chart/model-series';
import { xlsxChartKit } from '../chart-engine';
import { categoryValue } from '../chart-label';
import { mapCharts } from '../drawing-charts';
import { safeTokens } from '../formula/ref-text';
import type { CellValue, ChartObject, ExternalLink, Workbook, Worksheet } from '../model';
import { MAX_LINK_CELLS } from './external-read';
import { chartReferences, type ChartReference } from '../../chart/references';
import { externalNameTarget } from './external-names';

/** A range read directly by the chart. Expressions, spills and 3-D references
 * need Excel to evaluate them. Keep their cached data until then. */
function chartRange(formula: string, book: number, link: ExternalLink) {
	if (!formula.includes('[')) return;
	const tokens = safeTokens(formula)?.filter((token) => token.kind !== 'ws');
	const token = tokens?.length === 1 && tokens[0];
	if (
		!token ||
		!token.prefix ||
		token.prefix.sheet2 ||
		token.spill ||
		Number(token.prefix.book) !== book
	)
		return;
	const target =
		token.kind === 'name' && typeof token.value === 'string'
			? externalNameTarget(link, token.prefix, token.value)
			: token.kind === 'ref'
				? token
				: undefined;
	if (!target?.ref || !target.prefix) return;
	const { start, end, kind } = target.ref;
	if (kind !== 'area' && kind !== 'cell') return;
	if (start.col !== end.col && start.row !== end.row) return;
	if (start.col > end.col || start.row > end.row) return;
	return { start, end, sheet: target.prefix.sheet.toLowerCase() };
}

/** Stage the new chart objects alongside the external sheet cache. Both are
 * committed by one undo step. Repeated ranges count toward the same budget. */
export function refreshedChartDrawings(workbook: Workbook, book: number, link: ExternalLink) {
	const changes = new Map<number, Worksheet['drawings']>();
	const sheets = new Map(link.sheetNames.map((name, i) => [name.toLowerCase(), link.sheets[i]]));
	let remaining = MAX_LINK_CELLS;
	function refresh(source: ChartDataSource, name: boolean) {
		if (
			!source.formula ||
			source.cache?.viewLength !== undefined ||
			(source.kind !== 'numRef' && source.kind !== 'strRef')
		)
			return;
		const range = chartRange(source.formula, book, link);
		if (!range) return;
		const cache = sheets.get(range.sheet);
		if (!cache || cache.refreshError || cache.uncached) return;
		const { start, end } = range;
		const count = (end.row - start.row + 1) * (end.col - start.col + 1);
		if (name && count !== 1) return;
		remaining -= count;
		if (remaining < 0)
			throw new RangeError('The linked workbook update is too large. The saved values were kept.');
		const values: CellValue[] = [];
		for (let row = start.row; row <= end.row; row++)
			for (let col = start.col; col <= end.col; col++)
				values.push(cache.cells.get(`${row}:${col}`) ?? null);
		const kit = xlsxChartKit();
		if (source.kind === 'strRef')
			return kit.categorySource(
				values.map((value) => String(categoryValue(value))),
				source,
			);
		return kit.numberSource(
			values.map((v) => (typeof v === 'number' ? v : null)),
			source,
		);
	}
	function update(chart: ChartObject): ChartObject {
		if (!chart.chartSpace || chart.editBlocked) return chart;
		let draft: typeof chart.chartSpace | undefined;
		let entries: ChartReference[] | undefined;
		for (const [slot, ref] of chartReferences(chart.chartSpace).entries()) {
			const next = refresh(ref.source, !!ref.owner);
			if (!next) continue;
			draft ??= structuredClone(chart.chartSpace);
			entries ??= chartReferences(draft);
			const { source, owner, title } = entries[slot]!;
			Object.assign(source, next);
			const text = next.cache?.points[0]?.value ?? '';
			if (owner?.tx) owner.tx.text = text;
			if (title) title.text = text;
		}
		return draft ? xlsxChartKit().chartObjectFromSpace(draft, chart) : chart;
	}
	workbook.sheets.forEach((sheet, index) => {
		const drawings = sheet.drawings.map((drawing) => mapCharts(drawing, update));
		if (drawings.some((item, i) => item !== sheet.drawings[i])) changes.set(index, drawings);
	});
	return changes;
}
