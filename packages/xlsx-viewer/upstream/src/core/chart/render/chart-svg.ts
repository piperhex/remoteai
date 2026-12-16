import { chart3DApplies, chart3DSvg } from './chart-3d-svg';
import { chartContourSvg } from './chart-3d-surface';
import { regionMapSvg } from './chart-svg-region-map';
import { funnelSvg } from './chart-svg-funnel';
import { cartesianSvg } from './chart-svg-plots';
import { pieSvg, radarSvg } from './chart-svg-radial';
import { sunburstSvg, treemapSvg } from './chart-svg-hierarchy';
import { chartAccessibleName, chartDataDescription } from './chart-accessibility';
import { CHART_INSET_PX, esc, n, text, type Rect } from './chart-svg-util';
import type { ChartViewModel } from './chart-view';
import { chartAreaRect, chartTextAttributes, chartGradientPaint } from './chart-svg-appearance';
import { chartLegendSvg } from './chart-svg-legend';
import { chartRichTitleSvg } from './chart-svg-title-text';
import { chartAxisTitlesSvg } from './chart-svg-axis-titles';
import {
	calcChartDeviceText,
	calcChartDrawingScale,
	calcChartLayoutFontSize,
	calcChartPlaceholder,
	calcChartPlaceholderSvg,
	calcChartTickPosition,
	calcChartTitleInset,
	CSS_PX_PER_HUNDREDTH_MM,
	CALC_CHART_PRINTER_PIXEL,
	calcChartPrintAdvances,
	calcColumnChart,
} from './chart-svg-calc-print';
import {
	CHART_FONT_FAMILY,
	chartTextWidth,
	chartFontMetrics,
	fitChartText,
	type ChartSvgOptions,
} from './chart-svg-text-metrics';
export type { ChartSvgOptions } from './chart-svg-text-metrics';

/**
 * A standalone SVG document for a chart view model: title, legend, axes and series. Every piece
 * of text is escaped. Unsupported chart types (surface) render a labelled frame.
 */
export function renderChartSvg(
	model: ChartViewModel,
	width: number,
	height: number,
	options: ChartSvgOptions = {},
): string {
	const paint = chartGradientPaint(model, Math.max(1, width), Math.max(1, height));
	model = { ...paint.model, frameSize: { width: Math.max(1, width), height: Math.max(1, height) } };
	const w = Math.max(1, width);
	const h = Math.max(1, height);
	const calcPlaceholder = options.calcPrint && calcChartPlaceholder(model.type);
	const calcExtended = calcPlaceholder || (options.calcPrint && model.type === 'histogram');
	const out: string[] = [];
	let foregroundTitle = '';
	out.push(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${n(w)}" height="${n(h)}" viewBox="0 0 ${n(w)} ${n(h)}" font-family="${esc(options.defaultFontFamily ?? CHART_FONT_FAMILY)}" role="img">`,
	);
	// A chart is a picture: without a name and a readout of its data (`chart-accessibility.ts`) a
	// screen reader announces the title alone, or nothing when the chart shows no title.
	const accessibleName = chartAccessibleName(model, options.altText);
	if (accessibleName) out.push(`<title>${esc(accessibleName)}</title>`);
	const readout = chartDataDescription(model);
	if (readout) out.push(`<desc>${esc(readout)}</desc>`);
	if (paint.defs) out.push(paint.defs);
	out.push(chartAreaRect(model, 'chartArea', { x: 0, y: 0, w, h }));
	if (calcExtended && model.appearance?.chartArea?.lineColor === undefined)
		out.push(
			`<rect x="0.5" y="0.5" width="${n(w - 1)}" height="${n(h - 1)}" fill="none" stroke="#D9D9D9"/>`,
		);
	let area: Rect = {
		x: CHART_INSET_PX,
		y: CHART_INSET_PX,
		w: w - 2 * CHART_INSET_PX,
		h: h - 2 * CHART_INSET_PX,
	};
	const richTitle = chartRichTitleSvg(model, w, options, h);
	if (richTitle) {
		if (options.calcPrint || model.titleLayout || model.titleOverlay)
			foregroundTitle = richTitle.markup;
		else out.push(richTitle.markup);
		if (!model.titleOverlay)
			area = { ...area, y: area.y + richTitle.height, h: area.h - richTitle.height };
	} else if (model.title) {
		const attrs = chartTextAttributes(model, 'title', 14)!;
		const calcInset = calcColumnChart(model, options)
			? calcChartTitleInset(h)
			: options.calcPrint
				? 8
				: 0;
		if (calcExtended) attrs.weight = 'bold';
		const size = attrs.size ?? 14;
		const printTitleLayout =
			options.calcPrint && (calcColumnChart(model, options) || !!model.extraGroups?.length);
		const calcTitleFont =
			options.calcPrint && !calcExtended
				? chartFontMetrics(attrs, {
						...options,
						...(options.measurePrintFont && { measureFont: options.measurePrintFont }),
					})
				: undefined;
		const label = fitChartText(model.title, w - 16, attrs, options);
		const titleWidth = Math.min(w - 16, chartTextWidth(label, attrs, options) + 8);
		const font = chartFontMetrics(attrs, options);
		const titleHeight =
			calcInset + Math.max(24, font ? font.ascent + font.descent + 4 : size * 1.4 + 4);
		out.push(
			chartAreaRect(model, 'title', {
				x: (w - titleWidth) / 2,
				y: 4 + calcInset,
				w: Math.max(0, titleWidth),
				h: font ? font.ascent + font.descent + 4 : size * 1.4 + 4,
			}),
		);
		// Calc places the baseline below the diagram margin and a 30% font-height inset.
		const baseline = calcTitleFont
			? calcChartTitleInset(h) +
				4 +
				0.3 * size +
				calcTitleFont.ascent +
				(printTitleLayout ? CALC_CHART_PRINTER_PIXEL - CSS_PX_PER_HUNDREDTH_MM : 0)
			: 8 + size + calcInset - (calcExtended ? 2 : 0);
		const titleCenter =
			w / 2 - (calcTitleFont && printTitleLayout ? CSS_PX_PER_HUNDREDTH_MM * 2.5 : 0);
		const drawingScale =
			calcExtended || calcColumnChart(model, options) ? calcChartDrawingScale(w, h) : undefined;
		const layoutSize = calcChartLayoutFontSize(size, !!printTitleLayout);

		const titleMarkup = text(
			drawingScale ? calcChartTickPosition(titleCenter) : titleCenter,
			drawingScale ? calcChartTickPosition(baseline) : baseline,
			label,
			{
				anchor: 'middle',
				fill: '#404040',
				...attrs,
				...(calcTitleFont && calcChartPrintAdvances(label, attrs, options, printTitleLayout)),
				...(drawingScale && {
					...calcChartDeviceText(size, layoutSize, drawingScale),
					length:
						calcChartTickPosition(
							calcChartPrintAdvances(label, attrs, options, printTitleLayout).length,
						) * drawingScale.x,
				}),
			},
		);
		if (options.calcPrint) foregroundTitle = titleMarkup;
		else out.push(titleMarkup);
		if (!model.titleOverlay)
			area = { x: area.x, y: area.y + titleHeight, w: area.w, h: area.h - titleHeight };
	}
	if (!model.supported) {
		out.push(
			text(w / 2, area.y + area.h / 2, `${model.type} charts are not drawn`, { anchor: 'middle' }),
		);
		if (foregroundTitle) out.push(foregroundTitle);
		out.push('</svg>');
		return out.join('');
	}
	// Region maps own a continuous value legend rather than one categorical series key.
	const legend =
		model.type === 'regionMap'
			? { plot: area, foreground: false, markup: '' }
			: chartLegendSvg(model, area, { width: w, height: h }, options);
	area = legend.plot;
	if (!legend.foreground && !options.calcPrint) out.push(legend.markup);
	if (calcPlaceholder) {
		if (model.type === 'waterfall' && area.w > 4 && area.h > 4)
			out.push(cartesianSvg(model, area, { width: w, height: h }, options));
		out.push(calcChartPlaceholderSvg(w, h, options, model.type !== 'waterfall'));
	} else if (area.w > 4 && area.h > 4) {
		if (chart3DApplies(model)) out.push(chart3DSvg(model, area, options));
		else if (model.type === 'surface' && model.surfaceContour)
			out.push(chartContourSvg(model, area));
		else if (model.type === 'regionMap')
			out.push(regionMapSvg(model, area, options.mapApproximationLabel));
		else if (model.type === 'pie' || model.type === 'doughnut')
			out.push(pieSvg(model, area, options));
		else if (model.type === 'funnel') out.push(funnelSvg(model, area));
		else if (model.type === 'radar') out.push(radarSvg(model, area));
		else if (model.type === 'treemap') out.push(treemapSvg(model, area));
		else if (model.type === 'sunburst') out.push(sunburstSvg(model, area));
		else {
			const axes = chartAxisTitlesSvg(model, area, { width: w, height: h }, options);
			out.push(
				cartesianSvg(model, axes.plot, { width: w, height: h }, options, axes.categoryTitleReserve),
				axes.markup,
			);
		}
	}
	if (foregroundTitle && options.calcPrint) out.push(foregroundTitle);
	if (legend.foreground || options.calcPrint) out.push(legend.markup);
	if (foregroundTitle && !options.calcPrint) out.push(foregroundTitle);
	out.push('</svg>');
	return out.join('');
}
