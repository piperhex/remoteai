import { chartTableMetrics } from './chart-svg-data-table';
import { chartDateAxis } from './chart-svg-date-axis';
import { chartLineSvg } from './chart-svg-line';
import { chartPlotRect, wordColumnPlot } from './chart-svg-plot-layout';
import { hasManualLayoutFields, type ChartFrameSize } from '../manual-layout';
import { chartMarkerRadius, chartSeriesMarkerSvg } from './chart-svg-markers';
import { axisTickText, axisGridlines, axisLine } from './chart-svg-axes';
import {
	chartAxisRatio,
	chartAxisLabels,
	horizontalValueAxisAtTop,
	valueLabelsAtCategoryHighEnd,
} from './chart-view-axes';
import { fit, n, text, textWidth, type Rect } from './chart-svg-util';
import { extentOf } from '../extent';
import { calcDrawingCoordinate } from '../../drawingml/print-font-size';
import { categoryTotals, type ChartViewModel } from './chart-view';
import { chartAreaRect, chartStroke, chartTextAttributes } from './chart-svg-appearance';
import {
	chartFontMetrics,
	chartTextWidth,
	fitChartText,
	type ChartSvgOptions,
} from './chart-svg-text-metrics';
import { powerpointPrintPlot, sparsePowerpointLabelSpans } from './chart-svg-powerpoint-print';
import { pointLabels, type PointMark } from './chart-svg-labels';
import {
	CALC_AXIS_LABEL_GAP,
	CALC_CHART_MARGIN,
	CALC_CHART_PRINTER_PIXEL,
	CALC_EXTENDED_AXIS_COLOR,
	CALC_EXTENDED_AXIS_STROKE,
	CALC_EXTENDED_VALUE_LABEL_GAP,
	CSS_PX_PER_HUNDREDTH_MM,
	calcChartDeviceLabel,
	calcChartDeviceText,
	calcChartDrawingScale,
	calcChartFontSize,
	calcChartPrintAdvances,
	calcChartTickPosition,
	calcColumnChart,
	calcExtendedAxisTicks,
	calcHorizontalAxisBaseline,
} from './chart-svg-calc-print';

export interface Frame {
	order?: number[];
	plot: Rect;
	/** Value to pixel along the value axis. */
	value: (v: number) => number;
	/** Category index to the centre of its band along the category axis. */
	band: (i: number) => number;
	bandSize: number;
	powerpointPrint?: boolean;
	/** Value to pixel along the secondary value axis of a combination chart. */
	secondary?: (v: number) => number;
}

/** Axes, gridlines and labels; returns the plot frame for the series painters. */
export function cartesianAxes(
	model: ChartViewModel,
	area: Rect,
	out: string[],
	size?: ChartFrameSize,
	options?: ChartSvgOptions,
	categoryTitleReserve?: number,
): Frame | undefined {
	const scale = model.valueAxis;
	if (!scale) return undefined;
	const table = chartTableMetrics(model);
	if (table)
		area = {
			...area,
			x: Math.max(area.x, table.keyW + 8),
			w: Math.max(1, area.w - Math.max(0, table.keyW + 8 - area.x)),
			h: Math.max(1, area.h - table.height),
		};
	const labels = scale.ticks.map((t) => axisTickText(t, model.axes?.value, scale.percent));
	const valueAttrs = chartTextAttributes(model, 'valueAxis')!;
	const categoryAttrs = chartTextAttributes(model, 'categoryAxis')!;
	const valueSize = valueAttrs.size ?? 10;
	const categorySize = categoryAttrs.size ?? 10;
	const valueLabels =
		chartAxisLabels(model.axes?.value) && model.appearance?.valueAxis?.labelsVisible !== false;
	const categoryLabels =
		!table &&
		chartAxisLabels(model.axes?.category) &&
		model.appearance?.categoryAxis?.labelsVisible !== false;
	const labelW = valueLabels ? Math.max(...labels.map((l) => textWidth(l, valueSize)), 8) + 6 : 4;
	const horizontal = model.horizontal;
	const waterfall = options?.calcPrint && model.type === 'waterfall';
	const histogram = options?.calcPrint && model.type === 'histogram';
	const stock = options?.calcPrint && model.type === 'stock';
	const combo = options?.calcPrint && !!model.extraGroups?.length;
	const extended = histogram || waterfall;
	const stockOrCombo = stock || combo;
	const adjustPlot = stockOrCombo && !hasManualLayoutFields(model.plotLayout);
	const plotTopAdjustment = adjustPlot ? 0.34 : 0;
	const plotBottomAdjustment = adjustPlot ? 0.4 : 0;
	const columnMargin =
		size && calcColumnChart(model, options) ? size.height * CALC_CHART_MARGIN : 0;
	const chartBorder = model.appearance?.chartArea?.lineColor;
	const columnEdge =
		columnMargin && chartBorder && chartBorder !== 'none'
			? chartStroke(model, 'chartArea').width / 2
			: 0;
	const calcBottom = options?.calcPrint
		? waterfall
			? -10.22
			: histogram
				? 6.65
				: stockOrCombo
					? 8 - plotBottomAdjustment + (combo ? 0.065 : 0)
					: columnMargin
						? columnMargin + 1.91 - CSS_PX_PER_HUNDREDTH_MM
						: 0
		: 0;
	const calcTop = histogram
		? 3.36
		: waterfall
			? 6.5
			: stockOrCombo
				? 5 + plotTopAdjustment + (combo ? 0.127 : 0)
				: columnMargin
					? columnMargin + 0.83 - 2 * CSS_PX_PER_HUNDREDTH_MM
					: 0;
	const cats = Math.max(1, model.categories.length);
	const catW = Math.min(
		area.w * 0.3,
		Math.max(extentOf(model.categories.map((c) => textWidth(c, categorySize))).max, 8) + 6,
	);
	const second = horizontal ? undefined : model.secondaryAxis;
	const secondLabels =
		second?.ticks.map((t) => axisTickText(t, model.axes?.secondary, second.percent)) ?? [];
	const calcPlot =
		options && size && (stock || histogram || waterfall || combo || columnMargin > 0);
	// Calc reserves two percent of the chart frame plus the measured axis labels.
	const outerInset = calcPlot ? size.width * CALC_CHART_MARGIN : 0;
	const leftInset =
		calcPlot && valueLabels
			? Math.max(0, ...labels.map((label) => chartTextWidth(label, valueAttrs, options))) +
				(histogram ? 8.2 : waterfall ? 7.4 : columnMargin || combo ? 2.4 : 3) +
				(histogram ? CSS_PX_PER_HUNDREDTH_MM : columnMargin ? -CSS_PX_PER_HUNDREDTH_MM : 0)
			: labelW;
	const secondLabelsVisible = second !== undefined && chartAxisLabels(model.axes?.secondary);
	const secondW = second
		? secondLabelsVisible
			? calcPlot
				? Math.max(0, ...secondLabels.map((label) => chartTextWidth(label, valueAttrs, options))) +
					(combo ? 7.8 : 8.2)
				: Math.max(...secondLabels.map((l) => textWidth(l, valueSize)), 8) + 8
			: 4
		: 0;
	const highValueLabels =
		!options?.calcPrint && valueLabelsAtCategoryHighEnd(model.axes, horizontal);
	const left = calcPlot
		? Math.max(area.x, outerInset) + leftInset
		: area.x + (highValueLabels ? 4 : labelW);
	const right = calcPlot
		? Math.min(area.x + area.w, size.width - outerInset) -
			secondW -
			columnEdge -
			(histogram ? 0.5 + CSS_PX_PER_HUNDREDTH_MM : stock ? 0.5 : 0) -
			(waterfall && categoryLabels
				? Math.max(
						0,
						chartTextWidth(model.categories.at(-1) ?? '', categoryAttrs, options) / 2 - 1.4,
					)
				: 0)
		: area.x + area.w - (highValueLabels ? labelW : 4) - secondW;
	const valueBand = Math.max(16, valueSize * 1.5);
	const auto: Rect = horizontal
		? {
				x: area.x + catW,
				y: area.y + (highValueLabels ? valueBand : 0),
				w: Math.max(1, area.w - catW - 4),
				h: Math.max(1, area.h - valueBand),
			}
		: {
				x: left,
				y: area.y + 4 + calcTop,
				w: Math.max(1, right - left),
				h: Math.max(1, area.h - Math.max(20, categorySize * 1.5) - calcBottom - calcTop),
			};
	const printOptions = options?.powerpointPrint && {
		...options,
		...(options.powerpointPrint.measureText && {
			measureText: options.powerpointPrint.measureText,
		}),
	};
	const crossesOnCategory =
		!horizontal &&
		cats > 1 &&
		model.axes?.category?.source.kind !== 'date' &&
		(waterfall ||
			((model.type === 'line' || model.type === 'area') &&
				(model.axes?.value?.source.crossBetween === 'midCat' ||
					(!!printOptions && model.type === 'area' && !model.axes?.value?.source.crossBetween))));
	const reverseCategories = model.axes?.category?.range.reverseOrder;
	const rightCategory = model.categories[reverseCategories ? 0 : cats - 1] ?? '';
	const categoryPrintGap = categorySize * 0.86;
	const reverseValues = model.axes?.value?.range.reverseOrder;
	const printPlot =
		printOptions &&
		size &&
		powerpointPrintPlot(model, {
			frame: size,
			top: area.y,
			valueFontSize: valueSize,
			categoryFontSize: categorySize,
			valueLabelWidth: valueLabels
				? Math.max(0, ...labels.map((label) => chartTextWidth(label, valueAttrs, printOptions)))
				: undefined,
			categoryLabels,
			...(horizontal && {
				horizontalLabels: {
					categoryWidth: categoryLabels
						? Math.max(
								0,
								...model.categories.map((label) =>
									chartTextWidth(label, categoryAttrs, printOptions),
								),
							) + categoryPrintGap
						: 0,
					leftValueHalfWidth: valueLabels
						? chartTextWidth(
								(reverseValues ? labels.at(-1) : labels[0]) ?? '',
								valueAttrs,
								printOptions,
							) / 2
						: 0,
					rightValueHalfWidth: valueLabels
						? chartTextWidth(
								(reverseValues ? labels[0] : labels.at(-1)) ?? '',
								valueAttrs,
								printOptions,
							) / 2
						: 0,
				},
			}),
			...(secondLabelsVisible && {
				secondaryLabelWidth: Math.max(
					0,
					...secondLabels.map((label) => chartTextWidth(label, valueAttrs, printOptions)),
				),
			}),
			legendLabelWidth: Math.max(
				0,
				...model.series.map(({ name }) =>
					chartTextWidth(name, chartTextAttributes(model, 'legend'), printOptions),
				),
			),
			rightCategoryHalfWidth:
				crossesOnCategory && categoryLabels
					? chartTextWidth(rightCategory, categoryAttrs, printOptions) / 2
					: 0,
		});
	const wordPlot = wordColumnPlot(
		model,
		size,
		options,
		valueLabels ? labels : undefined,
		categoryLabels,
		categoryTitleReserve,
	);
	const initialPlot = printPlot || wordPlot?.plot || chartPlotRect(model, auto, area, size);
	const dateMarkup: string[] = [];
	const dateLabelBounds =
		categoryLabels && !printPlot && !hasManualLayoutFields(model.plotLayout) ? area : undefined;
	const measureWordDatePlot =
		options?.wordAxisTitleLayout && model.axes?.category?.source.kind === 'date' && dateLabelBounds;
	const wordValueFont =
		measureWordDatePlot && valueLabels ? chartFontMetrics(valueAttrs, options) : undefined;
	const wordValueLabels =
		measureWordDatePlot && valueLabels
			? {
					width: Math.max(0, ...labels.map((label) => chartTextWidth(label, valueAttrs, options))),
					size: valueSize,
					lineHeight: wordValueFont
						? wordValueFont.ascent + wordValueFont.descent
						: 1.22 * valueSize,
				}
			: undefined;
	const dates = chartDateAxis(
		model,
		initialPlot,
		dateMarkup,
		dateLabelBounds,
		options,
		wordValueLabels,
	);
	const plot = dates?.plot ?? initialPlot;
	const value = horizontal
		? (v: number): number => plot.x + chartAxisRatio(v, scale, model.axes?.value) * plot.w
		: (v: number): number => plot.y + plot.h - chartAxisRatio(v, scale, model.axes?.value) * plot.h;
	const bandSize =
		dates?.bandSize ?? (horizontal ? plot.h : plot.w) / (crossesOnCategory ? cats - 1 : cats);
	const index = (i: number): number => (reverseCategories ? cats - 1 - i : i);
	const band =
		dates?.band ??
		(horizontal
			? (i: number): number => plot.y + plot.h - bandSize * (index(i) + 0.5) // first category at the bottom, as Excel
			: (i: number): number => plot.x + bandSize * (index(i) + (crossesOnCategory ? 0 : 0.5)));
	out.push(chartAreaRect(model, 'plotArea', plot));
	const gridModel =
		histogram || waterfall
			? {
					...model,
					appearance: {
						...model.appearance,
						gridlineMajor: {
							lineColor: CALC_EXTENDED_AXIS_COLOR,
							lineWidth: (CALC_EXTENDED_AXIS_STROKE * 72) / 96,
							...model.appearance?.gridlineMajor,
						},
						categoryAxis: {
							lineColor: CALC_EXTENDED_AXIS_COLOR,
							lineWidth: (CALC_EXTENDED_AXIS_STROKE * 72) / 96,
							...model.appearance?.categoryAxis,
						},
					},
				}
			: model;
	out.push(axisGridlines(gridModel, model.axes?.value, scale.ticks, value, plot, horizontal));
	if (model.axes?.category?.source.majorGridlines || model.axes?.category?.source.minorGridlines)
		out.push(
			axisGridlines(
				model,
				model.axes.category,
				model.categories.map((_, i) => i),
				band,
				plot,
				!horizontal,
			),
		);

	const valueText = options?.calcPrint ? [] : out;
	// The auto plot insets move the grid edges. Keep the value labels on the text layout's span.
	const valueLabelY = (y: number) =>
		adjustPlot
			? y - plotTopAdjustment - ((y - plot.y) / plot.h) * (plotBottomAdjustment - plotTopAdjustment)
			: y;
	const wordValueLabelGap = dates?.wordValueLabelGap ?? wordPlot?.valueLabelGap;
	const valueLabelGap =
		wordValueLabelGap ??
		(printPlot
			? valueSize * 0.92
			: extended
				? CALC_EXTENDED_VALUE_LABEL_GAP
				: combo
					? 3.7
					: stock
						? 3.75
						: columnMargin
							? CALC_AXIS_LABEL_GAP - 2 * CSS_PX_PER_HUNDREDTH_MM
							: 4);
	const columnScale =
		columnMargin && size ? calcChartDrawingScale(size.width, size.height) : undefined;
	const extendedDevice =
		extended && size ? calcChartDrawingScale(size.width, size.height) : undefined;
	const valueDevice =
		columnScale ?? (combo && size ? calcChartDrawingScale(size.width, size.height) : undefined);
	const deviceValueBaseline = (t: number, scaleY: number) => {
		const unit = CSS_PX_PER_HUNDREDTH_MM;
		// Calc places each tick between integer plot boundaries before drawing the label.
		const top = Math.floor(plot.y / (scaleY * unit)) - (combo ? 1 : 0);
		const bottom = (combo ? Math.ceil : Math.floor)((plot.y + plot.h) / (scaleY * unit));
		const fraction = chartAxisRatio(t, scale, model.axes?.value);
		const tick = Math.floor(bottom - (bottom - top) * fraction + 1e-9);
		return (tick + Math.round(valueSize / 3 / unit) + (combo ? 1 : 0)) * unit * scaleY;
	};
	const deviceValueFont = valueDevice
		? (Math.round((valueSize * valueDevice.y) / CALC_CHART_PRINTER_PIXEL) *
				CALC_CHART_PRINTER_PIXEL) /
			(CSS_PX_PER_HUNDREDTH_MM * valueDevice.y)
		: 0;
	const valueLabelX =
		combo && valueDevice
			? (calcDrawingCoordinate(plot.x / valueDevice.x) - CALC_AXIS_LABEL_GAP) * valueDevice.x
			: extendedDevice
				? (calcChartTickPosition(plot.x / extendedDevice.x) - valueLabelGap) * extendedDevice.x
				: plot.x -
					(columnScale
						? (CALC_AXIS_LABEL_GAP - CSS_PX_PER_HUNDREDTH_MM * 0.75) * columnScale.x
						: valueLabelGap);
	// The extended value labels are vertically centered on the tick on the chart drawing grid.
	const valueBaseline = extended
		? calcChartTickPosition(valueSize * 0.345)
		: valueSize *
			(columnMargin ? 1 / 3 : calcPlot ? 0.37 : wordValueLabelGap !== undefined ? 0.28 : 0.3);
	const categoryDevice =
		columnScale ??
		extendedDevice ??
		(stock && size ? calcChartDrawingScale(size.width, size.height) : undefined);
	const categoryGrid = categoryDevice && (columnScale || stock) ? categoryDevice : undefined;
	const categoryLabelGap = extended ? 8 : 3 - plotBottomAdjustment;
	const columnLabelBaseline = columnScale
		? calcHorizontalAxisBaseline(
				(plot.y + plot.h) / columnScale.y - CSS_PX_PER_HUNDREDTH_MM,
				categorySize,
			) * columnScale.y
		: undefined;
	scale.ticks.forEach((t, i) => {
		const p = value(t);
		const label = labels[i] ?? '';
		if (horizontal) {
			if (valueLabels)
				valueText.push(
					text(
						p,
						highValueLabels
							? plot.y - (printPlot ? valueSize * 0.42 : 4)
							: plot.y + plot.h + valueSize + 2,
						label,
						{ anchor: 'middle', ...valueAttrs },
					),
				);
		} else {
			if (valueLabels)
				valueText.push(
					text(
						highValueLabels ? plot.x + plot.w + valueLabelGap : valueLabelX,
						valueDevice
							? deviceValueBaseline(t, valueDevice.y)
							: extendedDevice
								? (calcDrawingCoordinate(valueLabelY(p) / extendedDevice.y) + valueBaseline) *
									extendedDevice.y
								: valueLabelY(p) + valueBaseline,
						label,
						{
							anchor: highValueLabels ? 'start' : 'end',
							...valueAttrs,
							...(calcPlot && { size: calcChartFontSize(valueSize), precisePosition: true }),
							...(extendedDevice &&
								options &&
								calcChartDeviceLabel(label, valueAttrs, options, extendedDevice, true)),
							...(valueDevice &&
								options && {
									...calcChartDeviceLabel(label, valueAttrs, options, valueDevice),
									pdfDeviceFontSize: deviceValueFont,
								}),
						},
					),
				);
		}
	});
	// For bars the category axis crosses the horizontal scale; its own crossing selects the value.
	const source = (horizontal ? model.axes?.category : model.axes?.value)?.source;
	const crossing =
		source?.crosses === 'max'
			? scale.max
			: source?.crosses === 'min'
				? scale.min
				: (source?.crossesAt ?? 0);
	const zero = value(Math.min(Math.max(crossing, scale.min), scale.max));
	if (histogram || waterfall)
		out.push(calcExtendedAxisTicks(plot, scale, value, zero, crossesOnCategory ? cats - 1 : cats));
	if (horizontal)
		out.push(
			axisLine(model, model.axes?.category, 'categoryAxis', zero, plot.y, zero, plot.y + plot.h),
		);
	else
		out.push(
			axisLine(
				gridModel,
				model.axes?.category,
				'categoryAxis',
				plot.x,
				zero,
				plot.x + plot.w,
				zero,
			),
		);
	const valueAxis = model.axes?.value;
	if (
		horizontal &&
		(valueAxis?.source.crosses === 'max' || (printOptions && valueAxis?.source.spPr?.line))
	) {
		const y = horizontalValueAxisAtTop(model.axes) ? plot.y : plot.y + plot.h;
		out.push(axisLine(model, valueAxis, 'valueAxis', plot.x, y, plot.x + plot.w, y));
	} else if (!horizontal && printOptions && valueAxis?.source.spPr?.line) {
		const x = valueAxis.source.position === 'r' ? plot.x + plot.w : plot.x;
		out.push(axisLine(model, valueAxis, 'valueAxis', x, plot.y, x, plot.y + plot.h));
	}
	out.push(...dateMarkup);
	const step = Math.max(
		1,
		Math.ceil(cats / Math.max(1, Math.floor((horizontal ? plot.h : plot.w) / 14))),
	);
	const sparseSpans =
		printOptions && !horizontal && categoryLabels && !dates
			? sparsePowerpointLabelSpans(
					model.categories,
					step,
					model.axes?.category?.source.tickLabelSkip,
				)
			: undefined;
	const categoryBaseline =
		(waterfall ? zero : plot.y + plot.h) +
		(printPlot
			? categorySize * 1.58
			: (wordPlot?.categoryLabelBaseline ??
				categorySize + categoryLabelGap + (categoryDevice ? CSS_PX_PER_HUNDREDTH_MM : 0)));
	const categoryLabelBaseline = columnLabelBaseline ?? categoryBaseline;
	model.categories.forEach((c, i) => {
		const span = sparseSpans?.get(i);
		if (dates || !categoryLabels || (sparseSpans ? span === undefined : i % step !== 0)) return;
		const p = band(i);
		const label =
			printPlot && printOptions
				? fitChartText(c, bandSize * (span ?? step), categoryAttrs, printOptions)
				: fit(c, bandSize * step, categorySize);
		const deviceLength =
			categoryDevice && options
				? (categoryGrid ? calcDrawingCoordinate : calcChartTickPosition)(
						calcChartPrintAdvances(label, categoryAttrs, options).length,
					)
				: 0;
		const histogramStart =
			histogram && categoryDevice
				? (calcChartTickPosition(p / categoryDevice.x) - calcChartTickPosition(deviceLength / 2)) *
					categoryDevice.x
				: undefined;
		if (horizontal)
			out.push(
				text(
					plot.x - (printPlot ? categoryPrintGap : 4),
					p + categorySize * 0.3,
					printPlot && printOptions
						? fitChartText(c, plot.x - categoryPrintGap, categoryAttrs, printOptions)
						: fit(c, catW - 6, categorySize),
					{
						anchor: 'end',
						...categoryAttrs,
					},
				),
			);
		else
			out.push(
				text(
					histogramStart ??
						(categoryGrid
							? calcDrawingCoordinate(p / categoryGrid.x) * categoryGrid.x
							: categoryDevice
								? calcChartTickPosition(p / categoryDevice.x) * categoryDevice.x
								: p),
					categoryLabelBaseline,
					label,
					{
						anchor: histogramStart === undefined ? 'middle' : 'start',
						...categoryAttrs,
						...(columnMargin && { size: calcChartFontSize(categorySize), precisePosition: true }),
						...(categoryDevice &&
							options && {
								...calcChartDeviceText(
									categorySize,
									Math.round(categorySize),
									categoryDevice,
									!!(extendedDevice || stock),
								),
								length: deviceLength * categoryDevice.x,
							}),
					},
				),
			);
	});
	if (options?.calcPrint) out.push(...valueText);
	const frame: Frame = {
		plot,
		value,
		band,
		bandSize,
		...(printOptions ? { powerpointPrint: true } : {}),
		...(dates ? { order: dates.order } : {}),
	};
	if (second) {
		frame.secondary = (v) =>
			plot.y + plot.h - chartAxisRatio(v, second, model.axes?.secondary) * plot.h;
		out.push(
			axisLine(
				model,
				model.axes?.secondary,
				'valueAxis',
				plot.x + plot.w,
				plot.y,
				plot.x + plot.w,
				plot.y + plot.h,
			),
		);
		if (
			model.axes?.secondary?.source.majorGridlines ||
			model.axes?.secondary?.source.minorGridlines
		)
			out.push(
				axisGridlines(model, model.axes.secondary, second.ticks, frame.secondary, plot, false),
			);
		if (secondLabelsVisible)
			second.ticks.forEach((t, i) => {
				const label = secondLabels[i] ?? '';
				out.push(
					text(
						plot.x +
							plot.w +
							(combo ? CALC_EXTENDED_VALUE_LABEL_GAP : printPlot ? valueSize * 0.92 : 4),
						valueLabelY(frame.secondary!(t)) + valueSize * (combo ? 0.37 : 0.3),
						label,
						{
							anchor: 'start',
							...valueAttrs,
							...(combo &&
								options && {
									...calcChartPrintAdvances(label, valueAttrs, options),
									precisePosition: true,
								}),
						},
					),
				);
			});
	}
	return frame;
}

/** Values to plot per series, after percent-stacking. */
export function plotted(model: ChartViewModel): (number | null)[][] {
	if (model.grouping !== 'percentStacked') return model.series.map((s) => s.values);
	const totals = categoryTotals(model);
	return model.series.map((s) =>
		s.values.map((v, i) => (v === null ? null : v / (totals[i] || 1))),
	);
}

export function linesAndAreas(model: ChartViewModel, frame: Frame, out: string[]): void {
	const values = plotted(model);
	const stacked = model.grouping === 'stacked' || model.grouping === 'percentStacked';
	const acc = new Array<number>(model.categories.length).fill(0);
	const area = model.type === 'area';
	const marks: PointMark[] = [];
	const layers: {
		points: [number, number][];
		lower: [number, number][];
		color: string;
		filter: string;
		series: ChartViewModel['series'][number];
	}[] = [];
	model.series.forEach((s, si) => {
		const points: [number, number][] = [];
		const lower: [number, number][] = [];
		(frame.order ?? model.categories.map((_, i) => i)).forEach((i) => {
			const v = values[si]?.[i] ?? null;
			if (v === null && !area) {
				points.push([NaN, NaN]);
				return;
			}
			const below = stacked ? (acc[i] ?? 0) : 0;
			const top = below + (v ?? 0);
			if (stacked) acc[i] = top;
			const x = frame.band(i);
			const topY = frame.value(top);
			const bottomY = frame.value(below);
			points.push([x, topY]);
			marks.push({
				series: s,
				index: i,
				x: frame.band(i),
				y: area ? (topY + bottomY) / 2 : topY,
				radius: area ? 0 : chartMarkerRadius(s, i, 2.5, frame.powerpointPrint),
			});
			lower.push([x, bottomY]);
		});
		layers.push({
			series: s,
			points,
			lower,
			color: s.color,
			filter: s.shadowFilter ? ` filter="${s.shadowFilter}"` : '',
		});
	});
	// PowerPoint's PDF paints ordinary area series opaque in chart order.
	const paintOrder = area && !frame.powerpointPrint ? [...layers].reverse() : layers;
	for (const { points, lower, color, filter, series } of paintOrder) {
		if (area) {
			const poly = [...points, ...[...lower].reverse()]
				.map(([x, y]) => `${n(x)},${n(y)}`)
				.join(' ');
			out.push(`<polygon points="${poly}" fill="${color}"${filter}/>`);
			continue;
		}
		let segment: { x: number; y: number }[] = [];
		const flush = (): void => {
			out.push(chartLineSvg(segment, series));
			segment = [];
		};
		for (const [x, y] of points) {
			if (Number.isNaN(x)) flush();
			else segment.push({ x, y });
		}
		flush();
		points.forEach(([x, y], index) => {
			if (!Number.isNaN(x))
				out.push(
					chartSeriesMarkerSvg(
						series,
						frame.order?.[index] ?? index,
						x,
						y,
						2.5,
						frame.powerpointPrint,
					),
				);
		});
	}
	pointLabels(model, marks, out);
}
