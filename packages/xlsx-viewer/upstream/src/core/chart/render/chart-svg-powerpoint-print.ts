import { hasManualLayoutFields, type ChartFrameSize } from '../manual-layout';
import { chartPointsToPixels } from './chart-appearance';
import { chartTextAttributes } from './chart-svg-appearance';
import { CHART_INSET_PX, type Rect } from './chart-svg-util';
import type { ChartViewModel } from './chart-view';
import { valueLabelsAtCategoryHighEnd } from './chart-view-axes';

export const POWERPOINT_PRINT_CHART_INSET = chartPointsToPixels(11);

/** Number of category bands available before a centred label would overlap its neighbours. */
export function sparsePowerpointLabelSpans(
	categories: readonly string[],
	defaultStep: number,
	authoredStep?: number,
): ReadonlyMap<number, number> | undefined {
	if (categories.every((label) => label.trim())) return undefined;
	const visible: number[] = [];
	for (const [index, label] of categories.entries()) {
		if (!label.trim()) continue;
		const previous = visible.at(-1);
		if (
			authoredStep
				? index % authoredStep !== 0
				: previous !== undefined && index - previous < defaultStep
		)
			continue;
		visible.push(index);
	}
	return new Map(
		visible.map((index, i) => {
			const previous = visible[i - 1];
			const next = visible[i + 1];
			return [
				index,
				Math.min(
					previous === undefined ? categories.length : index - previous,
					next === undefined ? categories.length : next - index,
				),
			];
		}),
	);
}

interface PrintPlotMetrics {
	frame: ChartFrameSize;
	top: number;
	valueFontSize: number;
	categoryFontSize: number;
	valueLabelWidth: number | undefined;
	secondaryLabelWidth?: number;
	categoryLabels: boolean;
	rightCategoryHalfWidth: number;
	legendLabelWidth?: number;
	horizontalLabels?: {
		categoryWidth: number;
		leftValueHalfWidth: number;
		rightValueHalfWidth: number;
	};
}

/** Chart-frame and font-relative reservations observed in PowerPoint 16 PDF exports. */
export function powerpointPrintPlot(
	model: ChartViewModel,
	metrics: PrintPlotMetrics,
): Rect | undefined {
	if (
		!['bar', 'column', 'line', 'area', 'scatter', 'bubble'].includes(model.type) ||
		model.dataTable ||
		model.axes?.category?.source.position === 't' ||
		hasManualLayoutFields(model.plotLayout) ||
		hasManualLayoutFields(model.titleLayout) ||
		hasManualLayoutFields(model.legendLayout)
	)
		return undefined;

	// The outside inset stays fixed as the chart frame grows. Tick-label bands follow the text.
	const inset = POWERPOINT_PRINT_CHART_INSET;
	const topReservation =
		model.showLegend && !model.legendOverlay && model.legendPosition === 't'
			? Math.max(16, (chartTextAttributes(model, 'legend').size ?? 10) * 1.4) + 4
			: 0;
	const titleHeight = Math.max(0, metrics.top - CHART_INSET_PX - topReservation);
	const titleBand = titleHeight ? titleHeight + chartPointsToPixels(1.5) : 0;
	const valueBand =
		metrics.valueLabelWidth === undefined ? 0 : metrics.valueLabelWidth + metrics.valueFontSize / 2;
	const secondaryBand =
		metrics.secondaryLabelWidth === undefined
			? 0
			: metrics.secondaryLabelWidth + metrics.valueFontSize / 2;
	const categoryBand = metrics.categoryLabels ? metrics.categoryFontSize * 1.4 : 0;
	const legendAttrs = chartTextAttributes(model, 'legend');
	const legend = model.showLegend && !model.legendOverlay ? model.legendPosition : undefined;
	const legendBand = (legendAttrs.size ?? 10) * 1.2 + chartPointsToPixels(12);
	const sideBand = (metrics.legendLabelWidth ?? 0) + (legendAttrs.size ?? 10) * 1.83;
	const topBand = legend === 't' ? legendBand : legend === 'tr' ? legendBand * 1.5 : 0;
	const bottomBand = legend === 'b' ? legendBand : legend === 'tr' ? CHART_INSET_PX : 0;
	const high = valueLabelsAtCategoryHighEnd(model.axes, model.horizontal);

	if (metrics.horizontalLabels) {
		const { categoryWidth, leftValueHalfWidth, rightValueHalfWidth } = metrics.horizontalLabels;
		const labelBand = metrics.valueLabelWidth === undefined ? 0 : metrics.valueFontSize * 1.4;
		const x = inset + Math.max(categoryWidth, leftValueHalfWidth) + (legend === 'l' ? sideBand : 0);
		const y = inset + titleBand + topBand + (high ? labelBand : 0);
		const w =
			metrics.frame.width -
			x -
			inset -
			rightValueHalfWidth -
			(legend === 'r' || legend === 'tr' ? sideBand : 0);
		const h = metrics.frame.height - y - inset - (high ? 0 : labelBand) - bottomBand;
		return w > 0 && h > 0 ? { x, y, w, h } : undefined;
	}

	const x = inset + (high ? 0 : valueBand) + (legend === 'l' ? sideBand : 0);
	const y = inset + titleBand + topBand;
	const w =
		metrics.frame.width -
		x -
		inset -
		(high ? valueBand : 0) -
		metrics.rightCategoryHalfWidth -
		secondaryBand -
		(legend === 'r' || legend === 'tr' ? sideBand : 0);
	const h = metrics.frame.height - y - inset - categoryBand - bottomBand;
	return w > 0 && h > 0 ? { x, y, w, h } : undefined;
}
