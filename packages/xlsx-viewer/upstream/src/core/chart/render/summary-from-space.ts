// Builds the painter's chart summary from the format-neutral chart model (`parseChartSpace`): the
// first chart group decides the chart type, its series give the cached data, references and
// colours. Lifted from the spreadsheet chart reader so every format maps a chart part one way.
import { summaryMarkers } from './chart-view-markers';
import { chartSourceValues } from '../data-cache';
import { resolveAutoTitleText } from '../auto-title';
import type { ChartGroupKind, ChartSpace } from '../model';
import type { ChartDataLabels, ChartShapeProperties, ChartSpaceSeries } from '../model-series';
import type { ChartStyleDefinition } from '../style-definition';
import type { DrawingColor, DrawingFill } from '../../drawingml/types';
import { summaryAnalysis } from './summary-analysis';
import { chartPictureOptionsStack, chartPictureOptionsUnit } from './chart-picture-paint';
import { summaryDataLabels } from './summary-labels';
import type {
	Chart3DBarShape,
	ChartSummary,
	ChartSummaryGroup,
	ChartSummarySeries,
	ChartSummaryType,
	StockSummaryStyle,
} from './summary';

const BAR_SHAPES: ReadonlySet<string> = new Set<Chart3DBarShape>([
	'box',
	'cylinder',
	'cone',
	'coneToMax',
	'pyramid',
	'pyramidToMax',
]);

const barShapeOf = (raw: string | undefined): Chart3DBarShape | undefined =>
	raw && BAR_SHAPES.has(raw) ? (raw as Chart3DBarShape) : undefined;

const solidColor = (fill: DrawingFill | undefined): DrawingColor | undefined =>
	fill?.kind === 'solid' ? fill.color : undefined;

/** Whether a fill is written as `a:solidFill` (even one whose colour could not be read). */
const isSolidFill = (fill: DrawingFill | undefined): boolean =>
	fill?.kind === 'solid' || (fill?.kind === 'unsupported' && fill.element === 'solidFill');

const GROUP_TYPES: Record<ChartGroupKind, ChartSummaryType> = {
	bar: 'bar',
	line: 'line',
	area: 'area',
	pie: 'pie',
	ofPie: 'pie',
	doughnut: 'doughnut',
	scatter: 'scatter',
	radar: 'radar',
	bubble: 'bubble',
	stock: 'stock',
	surface: 'surface',
};

const GROUPINGS = new Set(['clustered', 'stacked', 'percentStacked', 'standard']);

/** One series of the summary: cached data, references and its primary DrawingML paint. */
export function chartSummarySeries(
	source: ChartSpaceSeries,
	chartType: ChartSummaryType,
	groupLabels?: ChartDataLabels,
	groupSmooth?: boolean,
): ChartSummarySeries {
	const categories = source.categories ?? source.xValues;
	const values = source.values ?? source.yValues;
	const numeric = (v: string | number | boolean | null | undefined): number | null =>
		typeof v === 'number' ? v : v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
	const out: ChartSummarySeries = {
		categories: chartSourceValues(categories),
		values: chartSourceValues(values).map(numeric),
	};
	const smooth = source.smooth ?? groupSmooth;
	if (smooth !== undefined) out.smooth = smooth;
	if (source.spPr?.line) out.line = source.spPr.line;
	if (values?.cache?.formatCode !== undefined) out.numberFormat = values.cache.formatCode;
	if (source.bubbleSizes) {
		out.bubbleSizes = chartSourceValues(source.bubbleSizes).map(numeric);
		if (source.bubbleSizes.formula) out.bubbleSizesRef = source.bubbleSizes.formula;
	}
	const name = source.tx?.text ?? source.tx?.value;
	if (name !== undefined) out.name = name;
	const nameRef = source.tx?.reference?.formula;
	if (nameRef) out.nameRef = nameRef;
	if (categories?.formula) out.categoriesRef = categories.formula;
	if (values?.formula) out.valuesRef = values.formula;
	if (source.spPr?.effectsXml) out.effectsXml = source.spPr.effectsXml;
	// Lines draw in their outline colour, other series in their fill; scatter falls back to markers.
	const primary = ['line', 'scatter', 'radar'].includes(chartType)
		? source.spPr?.line?.fill
		: source.spPr?.fill;
	const fill =
		chartType === 'scatter' && !isSolidFill(primary) ? source.marker?.spPr?.fill : primary;
	const drawingColor = solidColor(fill);
	if (drawingColor) out.drawingColor = drawingColor;
	if (fill && fill.kind !== 'solid' && !(chartType === 'scatter' && fill.kind === 'none'))
		out.fill = fill;
	const points: NonNullable<ChartSummarySeries['pointColors']> = {};
	const pointFills: NonNullable<ChartSummarySeries['pointFills']> = {};
	const pointLines: NonNullable<ChartSummarySeries['pointLines']> = {};
	const pointExplosions: NonNullable<ChartSummarySeries['pointExplosions']> = {};
	for (const point of source.dataPoints) {
		const properties: ChartShapeProperties | undefined = point.spPr ?? point.marker?.spPr;
		if (point.index === undefined) continue;
		const pointColor = solidColor(properties?.fill);
		if (pointColor) points[point.index] = pointColor;
		if (properties?.fill && properties.fill.kind !== 'solid')
			pointFills[point.index] = properties.fill;
		if (point.spPr?.line) pointLines[point.index] = point.spPr.line;
		if (point.explosion !== undefined) pointExplosions[point.index] = point.explosion;
	}
	if (Object.keys(points).length) out.pointColors = points;
	if (Object.keys(pointFills).length) out.pointFills = pointFills;
	if (Object.keys(pointLines).length) out.pointLines = pointLines;
	if (Object.keys(pointExplosions).length) out.pointExplosions = pointExplosions;
	if (source.explosion !== undefined) out.explosion = source.explosion;
	const barShape = barShapeOf(source.shape);
	if (barShape) out.barShape = barShape;
	if ('pictureOptionsXml' in source && chartPictureOptionsStack(source.pictureOptionsXml)) {
		out.pictureStack = true;
		const unit = chartPictureOptionsUnit(source.pictureOptionsXml);
		if (unit !== undefined) out.pictureStackUnit = unit;
	}
	const dataLabels = summaryDataLabels(source, groupLabels);
	if (dataLabels) out.dataLabels = dataLabels;
	Object.assign(out, summaryAnalysis(source));
	return out;
}

function groupSeries(
	group: ChartSpace['plotArea']['groups'][number],
	type: ChartSummaryType,
): ChartSummarySeries[] {
	const scatterStyle = group.scatterStyle;
	const smooth =
		group.smooth ?? (scatterStyle ? ['smooth', 'smoothMarker'].includes(scatterStyle) : undefined);
	return group.series.map((source, index) => ({
		...chartSummarySeries(source, type, group.dataLabels, smooth),
		...summaryMarkers(source, group, index),
		...(group.kind === 'scatter'
			? { showLine: !['marker', 'none'].includes(scatterStyle ?? 'marker') }
			: {}),
	}));
}

/** The id of the value axis a group plots against (its `c:axId` that names a `c:valAx`). */
function valueAxisId(chartSpace: ChartSpace, axisIds: readonly number[]): number | undefined {
	return axisIds.find((id) =>
		chartSpace.plotArea.axes.some((a) => a.id === id && a.kind === 'val'),
	);
}

/** The line and bar formatting a stock group writes (`c:hiLowLines`, `c:upBars`, `c:downBars`). */
function stockStyle(group: ChartSpace['plotArea']['groups'][number]): StockSummaryStyle {
	return {
		...(group.hiLowLinesSpPr ? { hiLowLines: group.hiLowLinesSpPr } : {}),
		...(group.upBars?.spPr ? { upBars: group.upBars.spPr } : {}),
		...(group.downBars?.spPr ? { downBars: group.downBars.spPr } : {}),
		...(group.upDownBarsGapWidth === undefined ? {} : { gapWidth: group.upDownBarsGapWidth }),
	};
}

/**
 * The groups after the first that a combination chart layers over it. Bar, column, line and area
 * groups are kept (bar groups only over a vertical first group); a group on another value axis is
 * secondary. A stock group is kept over a column first group (volume stock charts). Pie, scatter,
 * radar and surface groups are not combined.
 */
function extraGroups(chartSpace: ChartSpace, firstType: ChartSummaryType): ChartSummaryGroup[] {
	const [first, ...rest] = chartSpace.plotArea.groups;
	if (!first || !['column', 'line', 'area'].includes(firstType)) return [];
	const primary = valueAxisId(chartSpace, first.axisIds);
	const out: ChartSummaryGroup[] = [];
	for (const group of rest) {
		// A stock group is layered over volume columns (volume-open-high-low-close).
		const stockOverColumns = group.kind === 'stock' && firstType === 'column';
		if (group.is3D || !(['bar', 'line', 'area'].includes(group.kind) || stockOverColumns)) continue;
		const type: ChartSummaryGroup['chartType'] =
			group.kind === 'bar' ? 'column' : (group.kind as 'line' | 'area' | 'stock');
		const entry: ChartSummaryGroup = {
			chartType: type,
			series: groupSeries(group, type),
			secondary: valueAxisId(chartSpace, group.axisIds) !== primary,
		};
		if (group.grouping && GROUPINGS.has(group.grouping))
			entry.grouping = group.grouping as NonNullable<ChartSummaryGroup['grouping']>;
		if (type === 'stock') entry.stock = stockStyle(group);
		if (type === 'column') {
			if (group.gapWidth !== undefined) entry.barGapWidth = group.gapWidth;
			if (group.overlap !== undefined) entry.barOverlap = group.overlap;
		}
		if (entry.series.length) out.push(entry);
	}
	return out;
}

/** Part-level metadata read beside the chart model (`readChartFormatting`, style parts). */
export interface ChartSummaryExtras {
	formatting?: ChartStyleDefinition;
	colorPalette?: number;
	styleDefinition?: ChartStyleDefinition;
}

/** The painter's summary of a parsed `c:chartSpace`. */
export function chartSummaryFromSpace(
	chartSpace: ChartSpace,
	extras: ChartSummaryExtras = {},
): ChartSummary {
	const [group, ...others] = chartSpace.plotArea.groups;
	let chartType: ChartSummaryType = group ? GROUP_TYPES[group.kind] : 'column';
	if (chartType === 'bar' && group?.barDirection !== 'bar') chartType = 'column';
	const series = group ? groupSeries(group, chartType) : [];
	// Office uses separate scatter groups for line and marker styles on the same axes.
	if (group?.kind === 'scatter' && group.axisIds.length === 2) {
		for (const other of others) {
			if (
				other.kind === 'scatter' &&
				other.axisIds.length === 2 &&
				group.axisIds.every((id) => other.axisIds.includes(id))
			) {
				series.push(...groupSeries(other, chartType));
			}
		}
	}
	const summary: ChartSummary = {
		chartType,
		series,
		showLegend: chartSpace.legend !== undefined,
		axes: chartSpace.plotArea.axes,
		axisIds: group?.axisIds ?? [],
	};
	if (chartSpace.plotArea.dataTable) summary.dataTable = chartSpace.plotArea.dataTable;
	if (chartSpace.date1904 !== undefined) summary.date1904 = chartSpace.date1904;
	if (chartSpace.plotArea.layout) summary.plotLayout = chartSpace.plotArea.layout;
	const combined = extraGroups(chartSpace, chartType);
	if (combined.length) summary.extraGroups = combined;
	if (chartType === 'stock' && group) summary.stock = stockStyle(group);
	if (chartType === 'bubble' && group) {
		const sizeRepresents = group.sizeRepresents === 'w' ? 'w' : 'area';
		summary.bubble = {
			sizeRepresents,
			...(group.bubbleScale === undefined ? {} : { bubbleScale: group.bubbleScale }),
			showNegativeBubbles: group.showNegativeBubbles === true,
		};
	}
	if (group?.is3D) {
		const v = chartSpace.view3D;
		summary.view3D = {
			...(v?.rotX === undefined ? {} : { rotX: v.rotX }),
			...(v?.rotY === undefined ? {} : { rotY: v.rotY }),
			...(v?.perspective === undefined ? {} : { perspective: v.perspective }),
			...(v?.rightAngleAxes === undefined ? {} : { rAngAx: v.rightAngleAxes }),
			...(v?.depthPercent === undefined ? {} : { depthPercent: v.depthPercent }),
			...(v?.heightPercent === undefined ? {} : { hPercent: v.heightPercent }),
			...(group.gapDepth === undefined ? {} : { gapDepth: group.gapDepth }),
		};
	}
	const groupShape = barShapeOf(group?.shape);
	if (groupShape) summary.barShape = groupShape;
	if (group?.wireframe !== undefined) summary.wireframe = group.wireframe;
	if (group?.element === 'surfaceChart') summary.surfaceContour = true;
	if (group?.firstSliceAngle !== undefined) summary.firstSliceAngle = group.firstSliceAngle;
	if (group?.holeSize !== undefined) summary.holeSize = group.holeSize;
	if (chartSpace.floor || chartSpace.sideWall || chartSpace.backWall) {
		summary.surfaces3D = {
			...(chartSpace.floor ? { floor: chartSpace.floor } : {}),
			...(chartSpace.sideWall ? { sideWall: chartSpace.sideWall } : {}),
			...(chartSpace.backWall ? { backWall: chartSpace.backWall } : {}),
		};
	}
	const grouping = group?.grouping;
	if (grouping && GROUPINGS.has(grouping))
		summary.grouping = grouping as NonNullable<ChartSummary['grouping']>;
	if (chartType === 'bar' || chartType === 'column') {
		for (const [value, field, fallback, min, max] of [
			[group?.gapWidth, 'barGapWidth', 150, 0, 500],
			[group?.overlap, 'barOverlap', 0, -100, 100],
		] as const) {
			const resolved = value ?? fallback;
			if (Number.isInteger(resolved) && resolved >= min && resolved <= max)
				summary[field] = resolved;
		}
	}
	if (chartSpace.title && chartSpace.autoTitleDeleted !== true) {
		const title =
			chartSpace.title.text ??
			resolveAutoTitleText({
				chartType,
				hasTitle: true,
				seriesNames: [...series, ...combined.flatMap((group) => group.series)].map(
					(item) => item.name ?? '',
				),
			});
		if (title !== undefined) summary.title = title;
	}
	const legendPos = chartSpace.legend?.position;
	if (legendPos && ['r', 'l', 't', 'b', 'tr'].includes(legendPos))
		summary.legendPosition = legendPos as NonNullable<ChartSummary['legendPosition']>;
	if (extras.formatting) summary.formatting = extras.formatting;
	if (extras.colorPalette !== undefined) summary.colorPalette = extras.colorPalette;
	if (extras.styleDefinition) summary.styleDefinition = extras.styleDefinition;
	return summary;
}
