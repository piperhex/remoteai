import {
	hasManualLayoutFields,
	resolveManualPlotRect,
	type ChartFrameSize,
} from '../manual-layout';
import type { ChartViewModel } from './chart-view';
import type { Rect } from './chart-svg-util';
import { chartPointsToPixels } from './chart-appearance';
import { chartTextAttributes } from './chart-svg-appearance';
import { chartFontMetrics, chartTextWidth, type ChartSvgOptions } from './chart-svg-text-metrics';

/** Share manual layout semantics while the painter supplies its measured axis bands. */
export function chartPlotRect(
	model: ChartViewModel,
	auto: Rect,
	outer: Rect,
	frame?: ChartFrameSize,
): Rect {
	if (!frame) return auto;
	const rect = resolveManualPlotRect(
		model.plotLayout,
		frame,
		{ x: auto.x, y: auto.y, width: auto.w, height: auto.h },
		{
			left: auto.x - outer.x,
			top: auto.y - outer.y,
			right: Math.max(0, outer.x + outer.w - auto.x - auto.w),
			bottom: Math.max(0, outer.y + outer.h - auto.y - auto.h),
		},
	);
	return rect ? { x: rect.x, y: rect.y, w: rect.width, h: rect.height } : auto;
}

/** Word reserves the title, legend and axis labels from the automatic column plot in points. */
export function wordColumnPlot(
	model: ChartViewModel,
	frame: ChartFrameSize | undefined,
	options: ChartSvgOptions | undefined,
	valueLabels: readonly string[] | undefined,
	categoryLabels: boolean,
	categoryTitleReserve = 0,
) {
	const category = model.axes?.category;
	const value = model.axes?.value;
	if (
		!options?.wordAxisTitleLayout ||
		!frame ||
		model.type !== 'column' ||
		model.grouping !== 'clustered' ||
		category?.source.position !== 'b' ||
		category.source.kind === 'date' ||
		value?.source.position !== 'l' ||
		hasManualLayoutFields(category.source.title?.layout) ||
		value.title ||
		model.titleText ||
		model.title?.includes('\n') ||
		model.dataTable ||
		model.extraGroups?.length ||
		model.secondaryAxis ||
		(model.showLegend && model.legendPosition !== 'b') ||
		[model.plotLayout, model.titleLayout, model.legendLayout].some(hasManualLayoutFields)
	)
		return undefined;
	const titleAttrs = chartTextAttributes(model, 'title', 14)!;
	if (
		model.title &&
		chartTextWidth(model.title, titleAttrs, options) > Math.max(1, frame.width * 0.8 - 8)
	)
		return undefined;

	const inset = chartPointsToPixels(11);
	const labelInset = chartPointsToPixels(6.5);
	const height = (part: 'title' | 'valueAxis' | 'categoryAxis' | 'legend', fallback: number) => {
		const attrs = chartTextAttributes(model, part, fallback)!;
		const font = chartFontMetrics(attrs, options);
		return font ? font.ascent + font.descent : (attrs.size ?? fallback) * 1.22;
	};
	const valueAttrs = chartTextAttributes(model, 'valueAxis', 10)!;
	const valueSize = valueAttrs.size ?? 10;
	const valueLabelGap = valueSize * 0.927;
	const left = valueLabels
		? labelInset +
			valueLabelGap +
			Math.max(0, ...valueLabels.map((label) => chartTextWidth(label, valueAttrs, options)))
		: inset;
	const top = valueLabels
		? Math.max(inset, chartPointsToPixels(5) + height('valueAxis', 10) / 2)
		: inset;
	const titleReserve =
		model.title && !model.titleOverlay ? chartPointsToPixels(9) + height('title', 14) : 0;
	const legendSize = chartTextAttributes(model, 'legend', 10)?.size ?? 10;
	// Word's horizontal legend uses a slightly shorter line box than the axis labels.
	const legendReserve =
		model.showLegend && !model.legendOverlay
			? chartPointsToPixels(12) + height('legend', 10) - legendSize / 80
			: 0;
	const categorySize = chartTextAttributes(model, 'categoryAxis', 10)?.size ?? 10;
	const categoryBand = categoryLabels
		? Math.max(inset, labelInset + height('categoryAxis', 10) + categorySize * 0.635)
		: inset;
	const plot = {
		x: left,
		y: top + titleReserve,
		w: frame.width - left - inset,
		h: frame.height - top - titleReserve - legendReserve - categoryBand - categoryTitleReserve,
	};
	return plot.w > 0 && plot.h > 0
		? { plot, valueLabelGap, categoryLabelBaseline: categorySize * 1.59 }
		: undefined;
}
