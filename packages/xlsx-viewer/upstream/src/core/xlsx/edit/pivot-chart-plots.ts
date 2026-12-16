import type { ChartPlotGroup, ChartSpace } from '../../chart/model';
import type { ChartSpaceSeries } from '../../chart/model-series';
import { categorySource, numberSource } from '../../chart/edit/series-data';
import { NS, buildXml, children, first, parseXml } from '../../xml/index';
import { pivotComboIndices } from '../pivot/chart-binding';
import type { PivotChartSeries } from '../pivot/chart-series';

export const COMBO_ERROR = 'This PivotChart cannot match the updated series to its plot groups.';

/** Replace data and header references without changing styling or axes. */
function updateSeries(series: ChartSpaceSeries, entry: PivotChartSeries): ChartSpaceSeries {
	const name = entry.name!;
	return {
		...series,
		tx:
			entry.nameRef && (!series.tx || series.tx.reference)
				? { text: name, reference: categorySource([name], undefined, entry.nameRef) }
				: { text: name, value: name },
		categories:
			entry.levels && entry.categoriesRef
				? {
						kind: 'multiLvlStrRef',
						formula: entry.categoriesRef,
						levels: entry.levels,
						levelPointCount: entry.categories.length,
					}
				: categorySource(entry.categories, undefined, entry.categoriesRef),
		values: numberSource(
			entry.values,
			entry.valuesRef ? series.values : undefined,
			entry.valuesRef,
		),
	};
}

/** Re-index surviving format records by name when the chart is reduced to
 * one plot. A new series has no prior formatting to carry over. */
function remapFormats(
	source: string | undefined,
	indices: Map<string, number>,
	data: PivotChartSeries[],
) {
	const doc = parseXml(`<c:root xmlns:c="${NS.c}">${source ?? '<c:pivotFmts/>'}</c:root>`);
	const formats = first(doc.documentElement, 'pivotFmts', NS.c);
	if (!formats) throw new Error(COMBO_ERROR);
	const targets = new Map<number, number>();
	data.forEach((entry, target) => {
		const old = indices.get(entry.name!);
		if (old !== undefined) targets.set(old, target);
	});
	const records = new Map<number, string>();
	for (const record of children(formats, 'pivotFmt', NS.c)) {
		const idx = first(record, 'idx', NS.c);
		if (!idx?.hasAttribute('val')) continue;
		const target = targets.get(Number(idx.getAttribute('val')));
		if (target === undefined) continue;
		idx.setAttribute('val', String(target));
		records.set(target, buildXml(record));
	}
	return `<c:pivotFmts>${data.map((_, i) => records.get(i) ?? `<c:pivotFmt><c:idx val="${i}"/></c:pivotFmt>`).join('')}</c:pivotFmts>`;
}

/** Excel 16 resets the chart to its first serialized plot type when the
 * number of series changes. Remove axes used only by discarded plots. */
function resetPlots(
	space: ChartSpace,
	data: PivotChartSeries[],
	indices: Map<string, number>,
): ChartSpace {
	const group = space.plotArea.groups[0]!;
	const series = data.map((entry, index) => {
		const previous = group.series.find((item) => item.index === indices.get(entry.name!));
		return updateSeries({ dataPoints: [], ...previous, index, order: index }, entry);
	});
	const axes = space.plotArea.axes.filter(
		(axis) => axis.id !== undefined && group.axisIds.includes(axis.id),
	);
	return {
		...space,
		pivotFormatsXml: remapFormats(space.pivotFormatsXml, indices, data),
		plotArea: { ...space.plotArea, groups: [{ ...group, series }], axes },
	};
}

/** Plot order can differ from report column order. Match stable names first,
 * then pair the remaining renamed columns by their original global indices. */
export function refreshPivotPlots(space: ChartSpace, data: PivotChartSeries[]): ChartSpace {
	const indices = pivotComboIndices(space);
	if (
		!indices ||
		!data.length ||
		data.some((entry) => !entry.name?.trim()) ||
		new Set(data.map((entry) => entry.name)).size !== data.length
	)
		throw new Error(COMBO_ERROR);
	if (indices.size !== data.length) return resetPlots(space, data, indices);
	const renamed: PivotChartSeries[] = [];
	const byIndex = new Map<number, PivotChartSeries>();
	for (const entry of data) {
		const index = indices.get(entry.name!);
		if (index === undefined) renamed.push(entry);
		else byIndex.set(index, entry);
	}
	const free = [...indices.values()].filter((i) => !byIndex.has(i)).sort((a, b) => a - b);
	renamed.forEach((entry, i) => byIndex.set(free[i]!, entry));
	const groups: ChartPlotGroup[] = space.plotArea.groups.map((group) => ({
		...group,
		series: group.series.map((series) => updateSeries(series, byIndex.get(series.index!)!)),
	}));
	return { ...space, plotArea: { ...space.plotArea, groups } };
}
