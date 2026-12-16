import { chartLineSvg } from './chart-svg-line';
import { chartPlotRect } from './chart-svg-plot-layout';
import type { ChartFrameSize } from '../manual-layout';
import { axisTickText, axisGridlines, axisLine } from './chart-svg-axes';
import { chartAxisRatio, chartAxisLabels, type ChartAxisView } from './chart-view-axes';
// Scatter and bubble plots: two numeric axes, then one dot per point (a bubble's radius follows its
// size, scaled as PowerPoint scales it: `../bubble-radius`).
import { computeBubbleRadius, maxBubbleSize, medianBubbleRadius } from '../bubble-radius';
import { scatterAnalysis } from './chart-svg-analysis';
import { niceScale, type AxisScale } from './chart-scale';
import { extentOf } from '../extent';
import { calcDrawingCoordinate } from '../../drawingml/print-font-size';
import { line, n, text, textWidth, type Rect } from './chart-svg-util';
import type { ChartViewModel } from './chart-view';
import { chartAreaRect, chartStroke, chartTextAttributes } from './chart-svg-appearance';
import { pointLabels, type PointMark } from './chart-svg-labels';
import { chartMarkerRadius, chartSeriesMarkerSvg } from './chart-svg-markers';
import { powerpointPrintPlot } from './chart-svg-powerpoint-print';
import { chartTextWidth, type ChartSvgOptions } from './chart-svg-text-metrics';
import {
	CALC_AXIS_LABEL_GAP,
	CALC_CHART_MARGIN,
	CSS_PX_PER_HUNDREDTH_MM,
	calcChartDeviceLabel,
	calcChartDrawingScale,
	calcChartFontSize,
	calcChartPrintAdvances,
	calcChartTickPosition,
	calcHorizontalAxisBaseline,
} from './chart-svg-calc-print';

export function scatter(
	model: ChartViewModel,
	area: Rect,
	out: string[],
	size?: ChartFrameSize,
	options?: ChartSvgOptions,
): void {
	const ys = model.valueAxis;
	const calcBubble = options?.calcPrint && model.type === 'bubble';
	const xs = calcBubble ? calcBubbleXAxis(model, model.axes?.category) : model.xAxis;
	if (!ys || !xs) return;
	const yLabels = ys.ticks.map((t) => axisTickText(t, model.axes?.value));
	const valueAttrs = chartTextAttributes(model, 'valueAxis')!;
	const categoryAttrs = chartTextAttributes(model, 'categoryAxis')!;
	const valueSize = valueAttrs.size ?? 10;
	const categorySize = categoryAttrs.size ?? 10;
	const xAxis = chartStroke(model, 'categoryAxis');
	const valueLabels =
		chartAxisLabels(model.axes?.value) && model.appearance?.valueAxis?.labelsVisible !== false;
	const categoryLabels =
		chartAxisLabels(model.axes?.category) &&
		model.appearance?.categoryAxis?.labelsVisible !== false;
	const labelW = valueLabels
		? Math.max(...yLabels.map((l) => textWidth(l, valueSize)), 8) + (calcBubble ? 3 : 6)
		: 4;
	const topInset = calcBubble ? valueSize * 0.45 + 4 : 4;
	const lineColor = model.appearance?.chartArea?.lineColor;
	const border =
		calcBubble && lineColor && lineColor !== 'none' ? chartStroke(model, 'chartArea').width : 0;
	const bubbleDevice =
		calcBubble && size ? calcChartDrawingScale(size.width, size.height) : undefined;
	const rightTick = model.axes?.category?.range.reverseOrder ? xs.ticks[0] : xs.ticks.at(-1);
	const bubbleRightLabel =
		categoryLabels && rightTick !== undefined && bubbleDevice && options
			? calcChartPrintAdvances(
					axisTickText(rightTick, model.axes?.category),
					categoryAttrs,
					options,
				).length
			: 0;
	const left = area.x + labelW - border / 2 + (bubbleDevice ? CSS_PX_PER_HUNDREDTH_MM : 0);
	const right =
		bubbleDevice && size
			? size.width * (1 - CALC_CHART_MARGIN) - (bubbleRightLabel * bubbleDevice.x + border) / 2
			: area.x + area.w - 8 - border / 2;
	const auto: Rect = {
		x: left,
		y: area.y + topInset,
		w: Math.max(1, bubbleDevice ? right - left : area.w - labelW - 8),
		h: Math.max(1, area.h - Math.max(20, categorySize * 1.5) - (topInset - 4)),
	};
	const printMetrics = options?.powerpointPrint;
	const measure = { ...options, ...printMetrics };
	const printPlot =
		printMetrics &&
		size &&
		powerpointPrintPlot(model, {
			frame: size,
			top: area.y,
			categoryFontSize: categorySize,
			valueFontSize: valueSize,
			valueLabelWidth: valueLabels
				? Math.max(0, ...yLabels.map((label) => chartTextWidth(label, valueAttrs, measure)))
				: undefined,
			categoryLabels,
			legendLabelWidth: Math.max(
				0,
				...model.series.map(({ name }) =>
					chartTextWidth(name, chartTextAttributes(model, 'legend'), measure),
				),
			),
			rightCategoryHalfWidth:
				categoryLabels && rightTick !== undefined
					? chartTextWidth(axisTickText(rightTick, model.axes?.category), categoryAttrs, measure) /
						2
					: 0,
		});
	const plot = printPlot || chartPlotRect(model, auto, area, size);
	const bubble = model.type === 'bubble' ? model.bubble : undefined;
	// One size scale for the whole chart, so bubbles stay comparable across series.
	const sizes = model.series.flatMap((s) => (s.sizes ?? []).filter((v): v is number => v !== null));
	const biggest = calcBubble ? extentOf(sizes).max : maxBubbleSize(sizes);
	const median = medianBubbleRadius(plot.w, plot.h);
	const radiusOf = (size: number | undefined): number | undefined => {
		if (!bubble || (size !== undefined && size < 0 && !bubble.showNegativeBubbles))
			return undefined;
		if (calcBubble)
			return size && biggest > 0
				? (Math.min(plot.w, plot.h) / 8) * Math.sqrt(Math.abs(size) / biggest)
				: undefined;
		return computeBubbleRadius(size, biggest, median, bubble);
	};
	// Like Excel, both axes extend by the largest radius so an edge bubble is never clipped.
	let reach = 0;
	if (bubble && !calcBubble)
		for (const s of model.series)
			s.values.forEach((_, i) => {
				reach = Math.max(reach, radiusOf(s.sizes?.[i] ?? undefined) ?? 0);
			});
	const widen = (s: AxisScale, length: number, axis?: ChartAxisView): AxisScale => {
		if (axis?.range.logScale) return s;
		const pad = (reach * (s.max - s.min || 1)) / Math.max(1, length - 2 * reach);
		return {
			...s,
			min: axis?.source.scaling.min === undefined ? s.min - pad : s.min,
			max: axis?.source.scaling.max === undefined ? s.max + pad : s.max,
		};
	};
	const xView = widen(xs, plot.w, model.axes?.category);
	const yView = widen(ys, plot.h, model.axes?.value);
	const px = (v: number): number =>
		plot.x + chartAxisRatio(v, xView, model.axes?.category) * plot.w;
	const py = (v: number): number =>
		plot.y + plot.h - chartAxisRatio(v, yView, model.axes?.value) * plot.h;
	out.push(chartAreaRect(model, 'plotArea', plot));
	out.push(axisGridlines(model, model.axes?.value, ys.ticks, py, plot, false));
	if (model.axes?.category)
		out.push(axisGridlines(model, model.axes.category, xs.ticks, px, plot, true));
	const valueText = options?.calcPrint ? [] : out;
	const plotBottom = plot.y + plot.h;
	const calcCategoryBaseline = bubbleDevice
		? (calcHorizontalAxisBaseline(plotBottom / bubbleDevice.y, categorySize) -
				CSS_PX_PER_HUNDREDTH_MM / 2) *
			bubbleDevice.y
		: calcHorizontalAxisBaseline(plotBottom, categorySize);
	ys.ticks.forEach((t, i) => {
		const label = yLabels[i] ?? '';
		if (valueLabels)
			valueText.push(
				text(
					plot.x -
						(printPlot
							? valueSize * 0.92
							: calcBubble
								? CALC_AXIS_LABEL_GAP * (bubbleDevice?.x ?? 1)
								: 4),
					bubbleDevice
						? (calcDrawingCoordinate(py(t) / bubbleDevice.y) +
								calcDrawingCoordinate(valueSize / 3)) *
								bubbleDevice.y
						: calcBubble
							? calcChartTickPosition(py(t)) + valueSize / 3
							: py(t) + valueSize * 0.3,
					label,
					{
						anchor: 'end',
						...valueAttrs,
						...(calcBubble && { size: calcChartFontSize(valueSize), precisePosition: true }),
						...(bubbleDevice &&
							options &&
							calcChartDeviceLabel(label, valueAttrs, options, bubbleDevice)),
					},
				),
			);
	});
	for (const t of xs.ticks) {
		const label = axisTickText(t, model.axes?.category);
		if (
			!model.axes?.category?.source.deleted &&
			model.axes?.category?.source.majorTickMark !== 'none'
		)
			out.push(line(px(t), plot.y + plot.h, px(t), plot.y + plot.h + 3, xAxis.color, xAxis.width));
		if (categoryLabels)
			out.push(
				text(
					bubbleDevice
						? (calcChartTickPosition(px(t) / bubbleDevice.x) - CSS_PX_PER_HUNDREDTH_MM / 2) *
								bubbleDevice.x
						: px(t),
					calcBubble
						? calcCategoryBaseline
						: plotBottom + (printPlot ? categorySize * 1.58 : categorySize + 3),
					label,
					{
						anchor: 'middle',
						...categoryAttrs,
						...(calcBubble && { size: calcChartFontSize(categorySize), precisePosition: true }),
						...(bubbleDevice &&
							options &&
							calcChartDeviceLabel(label, categoryAttrs, options, bubbleDevice)),
					},
				),
			);
	}
	if (options?.calcPrint) out.push(...valueText);
	out.push(
		axisLine(
			model,
			model.axes?.category,
			'categoryAxis',
			plot.x,
			plot.y + plot.h,
			plot.x + plot.w,
			plot.y + plot.h,
		),
	);
	out.push(
		axisLine(model, model.axes?.value, 'valueAxis', plot.x, plot.y, plot.x, plot.y + plot.h),
	);
	if (!bubble)
		for (const series of model.series) {
			if (!series.showLine) continue;
			let run: { x: number; y: number }[] = [];
			const flush = () => {
				out.push(chartLineSvg(run, series));
				run = [];
			};
			series.values.forEach((value, i) => {
				const x = series.xValues?.[i];
				if (value === null || x === null || x === undefined) flush();
				else run.push({ x: px(x), y: py(value) });
			});
			flush();
		}
	const marks: PointMark[] = [];
	for (const [si, s] of model.series.entries())
		s.values.forEach((v, i) => {
			const x = s.xValues?.[i] ?? null;
			if (v === null || x === null) return;
			const filter = s.shadowFilter ? ` filter="${s.shadowFilter}"` : '';
			const fill = s.pointColors?.[i] ?? s.color;
			if (!bubble) {
				out.push(chartSeriesMarkerSvg(s, i, px(x), py(v)));
				marks.push({ series: s, index: i, x: px(x), y: py(v), radius: chartMarkerRadius(s, i) });
				return;
			}
			// A negative-size bubble is not plotted at all unless the chart shows them.
			const r = radiusOf(s.sizes?.[i] ?? undefined);
			if (r === undefined) return;
			marks.push({ series: s, index: i, x: px(x), y: py(v), radius: r });
			const opacity = calcBubble ? '' : ' fill-opacity="0.6"';
			out.push(
				`<circle cx="${n(px(x))}" cy="${n(py(v))}" r="${n(r)}" fill="${fill}"${opacity} data-chart-series="${si}" data-chart-point="${i}"${filter}/>`,
			);
		});
	pointLabels(model, marks, out);
	scatterAnalysis(model, px, py, out, printMetrics ? plot : undefined);
}

function calcBubbleXAxis(model: ChartViewModel, axis: ChartAxisView | undefined) {
	const scaling = axis?.source.scaling;
	if (
		scaling?.min !== undefined ||
		scaling?.max !== undefined ||
		axis?.source.majorUnit !== undefined ||
		axis?.source.minorUnit !== undefined ||
		axis?.range.logScale
	)
		return model.xAxis;
	const values = model.series
		.flatMap((s) => s.xValues ?? [])
		.filter((v): v is number => v !== null);
	if (!values.length) return model.xAxis;
	const { min, max } = extentOf(values);
	return niceScale(min, max, { noZero: true });
}
