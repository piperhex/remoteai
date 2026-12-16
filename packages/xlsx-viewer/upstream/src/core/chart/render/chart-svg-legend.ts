import { rect, text, type Rect } from './chart-svg-util';
import type { ChartSeriesView, ChartViewModel } from './chart-view';
import { chartSeriesMarkerSvg } from './chart-svg-markers';
import { chartAreaRect, chartTextAttributes } from './chart-svg-appearance';
import {
	chartTextWidth,
	chartFontMetrics,
	fitChartText,
	type ChartSvgOptions,
} from './chart-svg-text-metrics';
import { extentOf } from '../extent';
import { hasManualLayoutFields, resolveManualLayoutRect } from '../manual-layout';
import { chartPointsToPixels } from './chart-appearance';
import { strokeAttributes } from './chart-svg-analysis';
import type { ChartStrokeView } from './chart-view-analysis';
import {
	calcChartDeviceText,
	calcChartDrawingScale,
	calcChartFontSize,
	calcChartPlaceholder,
	calcChartPrintAdvances,
	calcChartTickPosition,
	calcColumnChart,
	CSS_PX_PER_HUNDREDTH_MM,
} from './chart-svg-calc-print';

/** Keep the automatic reservation when a legend is moved; overlay releases it. */
export function chartLegendSvg(
	model: ChartViewModel,
	area: Rect,
	frame: { width: number; height: number },
	options: ChartSvgOptions,
): { plot: Rect; markup: string; foreground: boolean } {
	const automatic: string[] = [];
	const bounds: { box?: Rect } = {};
	const reserved = automaticLegend(model, area, frame, automatic, options, bounds);
	const plot = model.legendOverlay ? area : reserved;
	const box = bounds.box;
	if (!box) return { plot, markup: '', foreground: false };
	const manual = resolveManualLayoutRect(model.legendLayout, frame, {
		x: box.x,
		y: box.y,
		width: box.w,
		height: box.h,
	});
	if (!manual) return { plot, markup: automatic.join(''), foreground: !!model.legendOverlay };
	const entries = legendEntries(model, options.calcPrint);
	const attrs = chartTextAttributes(model, 'legend');
	const size = attrs.size ?? 10;
	const font = chartFontMetrics(attrs, options);
	const keySize = size / 2;
	const keyGap = size / 4;
	const widths = entries.map(
		(entry) => chartTextWidth(entry.label, attrs, options) + keySize + keyGap,
	);
	const horizontal =
		manual.width > manual.height &&
		widths.reduce((sum, width) => sum + width, 0) + size <= manual.width;
	const rowWidth = horizontal ? manual.width / entries.length : manual.width;
	const rowHeight = horizontal ? manual.height : manual.height / entries.length;
	const horizontalGap = Math.max(
		0,
		(manual.width - widths.reduce((sum, width) => sum + width, 0)) / (entries.length + 1),
	);
	let horizontalX = manual.x + horizontalGap;
	const markup = [
		chartAreaRect(model, 'legend', { x: manual.x, y: manual.y, w: manual.width, h: manual.height }),
	];
	const baselineOffset = font ? (font.ascent - font.descent) / 2 : size * 0.35;
	const widest = extentOf(widths).max;
	entries.forEach((entry, i) => {
		const available = horizontal
			? chartTextWidth(entry.label, attrs, options)
			: Math.max(0, rowWidth - size / 2 - keySize - keyGap);
		const label = fitChartText(entry.label, available, attrs, options);
		const contentWidth = Math.min(horizontal ? (widths[i] ?? 0) : widest, rowWidth - size / 2);
		const x = horizontal
			? horizontalX
			: manual.x + Math.max(size / 4, (rowWidth - contentWidth) / 2);
		const centerY = manual.y + (horizontal ? 0 : i * rowHeight) + rowHeight / 2;
		markup.push(rect(x, centerY - keySize / 2, keySize, keySize, entry.color));
		markup.push(text(x + keySize + keyGap, centerY + baselineOffset, label, attrs));
		if (horizontal) horizontalX += (widths[i] ?? 0) + horizontalGap;
	});
	return {
		plot,
		markup: `<g data-chart-legend-layout="true">${markup.join('')}</g>`,
		foreground: true,
	};
}

interface LegendEntry {
	label: string;
	color: string;
	stroke?: ChartStrokeView;
	lineSeries?: ChartSeriesView;
	series?: ChartSeriesView;
}

const TREND_NAMES = {
	linear: 'Linear',
	exponential: 'Exponential',
	logarithmic: 'Logarithmic',
	power: 'Power',
	polynomial: 'Polynomial',
	movingAvg: 'Moving Average',
} as const;

/** A single-line print legend, measured from the same font as the painted labels. */
function printHorizontalLegend(
	model: ChartViewModel,
	area: Rect,
	entries: readonly LegendEntry[],
	out: string[],
	options: ChartSvgOptions,
	bounds: { box?: Rect },
): boolean {
	const measureText = options.powerpointPrint?.measureText;
	if (
		!['b', 't'].includes(model.legendPosition) ||
		!measureText ||
		hasManualLayoutFields(model.legendLayout)
	)
		return false;
	const attrs = chartTextAttributes(model, 'legend');
	const size = attrs.size ?? 10;
	const key = Math.max(chartPointsToPixels(5.5), size / 2);
	const labelGap = size * 0.23;
	const entryGap = size * 0.83;
	const widths = entries.map(({ label }) =>
		chartTextWidth(label, attrs, { ...options, measureText }),
	);
	const width =
		widths.reduce((total, labelWidth) => total + key + labelGap + labelWidth, 0) +
		entryGap * (entries.length - 1);
	const pad = chartPointsToPixels(2);
	if (width + pad * 2 > area.w) return false;
	let x = area.x + (area.w - width) / 2 + pad;
	// The SVG chart area ends one inset inside the chart frame. Native print
	// places the legend baseline about 12 pt above the physical frame edge.
	const baseline =
		model.legendPosition === 't'
			? area.y + chartPointsToPixels(13.4)
			: area.y + area.h - chartPointsToPixels(6);
	const y = baseline - key - size * 0.04;
	const box = { x: x - pad, y: y - pad, w: width + pad * 2, h: key + pad * 2 };
	bounds.box = box;
	out.push(chartAreaRect(model, 'legend', box));
	entries.forEach(({ color, label, stroke }, index) => {
		out.push(
			stroke
				? `<line x1="${x}" y1="${y + key / 2}" x2="${x + key}" y2="${y + key / 2}" ${strokeAttributes(stroke)}/>`
				: rect(x, y, key, key, color),
		);
		out.push(text(x + key + labelGap, baseline, label, attrs));
		x += key + labelGap + widths[index]! + entryGap;
	});
	return true;
}

function legendEntries(model: ChartViewModel, calcPrint = false): LegendEntry[] {
	if (calcPrint && model.type === 'stock') {
		const close = model.series.at(-1);
		const stroke = model.stock?.wick ?? { color: '#404040', width: 1 };
		return close
			? [
					{
						label: close.name,
						color: stroke.color,
						lineSeries: {
							...close,
							color: stroke.color,
							stroke,
							marker: { symbol: 'none' },
						},
					},
				]
			: [];
	}
	if (
		calcPrint &&
		(model.type === 'waterfall' || model.type === 'treemap' || model.type === 'sunburst')
	)
		return model.series.slice(0, 1).map(({ color, name }) => ({ label: name, color }));
	if (model.type === 'pie' || model.type === 'doughnut') {
		const first = model.series[0];
		return model.categories.map((label, i) => ({
			label,
			color: first?.pointColors?.[i] ?? first?.color ?? '#4472C4',
		}));
	}
	if ((model.type === 'treemap' || model.type === 'sunburst') && model.hierarchy) {
		const first = model.series[0];
		return model.hierarchy.branches.map((label, i) => ({
			label,
			color:
				first?.pointColors?.[i % Math.max(1, first.pointColors.length)] ??
				first?.color ??
				'#4472C4',
		}));
	}
	if (model.type === 'waterfall' && model.waterfall)
		return [
			{ label: 'Increase', color: model.waterfall.colors.increase },
			{ label: 'Decrease', color: model.waterfall.colors.decrease },
			{ label: 'Total', color: model.waterfall.colors.total },
		];
	return [{ type: model.type, series: model.series }, ...(model.extraGroups ?? [])].flatMap(
		({ type, series }) =>
			series.map((s) => ({
				label: s.name,
				color: s.color,
				...(type === 'line' ? { lineSeries: s } : {}),
				...(type === 'scatter' ? { series: s } : {}),
			})),
	);
}

function legendKey(
	entry: LegendEntry,
	x: number,
	y: number,
	width: number,
	calcHeight?: number,
): string {
	const height = calcHeight ?? 8;
	const series = entry.lineSeries;
	if (!series || width === 8) return rect(x, y, width, height, entry.color);
	const source = series.stroke ?? { color: series.color, width: 2 };
	const stroke =
		calcHeight === undefined ? source : { ...source, width: Math.min(source.width, height) };
	const center = y + height / 2;
	const marker =
		series.marker && calcHeight !== undefined
			? { ...series.marker, size: height, fill: series.color, stroke: series.color, strokeWidth: 0 }
			: series.marker;
	return (
		`<line x1="${x}" y1="${center}" x2="${x + width}" y2="${center}" ${strokeAttributes(stroke)}/>` +
		chartSeriesMarkerSvg(
			{ color: series.color, ...(marker && { marker }) },
			0,
			x + width / 2,
			center,
			3,
		)
	);
}

/** Draws the legend and returns the area left for the plot. */
function automaticLegend(
	model: ChartViewModel,
	area: Rect,
	frame: { width: number; height: number },
	out: string[],
	options: ChartSvgOptions,
	bounds: { box?: Rect },
): Rect {
	const entries = legendEntries(model, options.calcPrint);
	if (!model.showLegend || entries.length === 0) return area;
	const printEntries = [
		...entries,
		...model.series.flatMap((series) =>
			(series.trendlines ?? []).map(({ name, fit, stroke }) => ({
				label: name ?? `${TREND_NAMES[fit.kind]} (${series.name})`,
				color: stroke.color,
				stroke,
			})),
		),
	];
	const pos = model.legendPosition;
	const attrs = chartTextAttributes(model, 'legend')!;
	const size = attrs.size ?? 10;
	const wordScatter =
		options.wordAxisTitleLayout &&
		model.type === 'scatter' &&
		(pos === 'l' || pos === 'r') &&
		!hasManualLayoutFields(model.legendLayout);
	const rowH = Math.max(16, size * (wordScatter ? 1.875 : 1.4));
	const lineKeys = options.calcPrint && entries.some(({ lineSeries }) => lineSeries);
	const measuredLineKeys = lineKeys && model.type !== 'stock';
	const comboKeys = measuredLineKeys && !!model.extraGroups?.length;
	const columnKeys = calcColumnChart(model, options);
	const columnDevice = columnKeys ? calcChartDrawingScale(frame.width, frame.height) : undefined;
	const measuredKeys = measuredLineKeys || columnKeys;
	const placeholder = options.calcPrint && calcChartPlaceholder(model.type);
	if (placeholder && size === 16) attrs.size = chartPointsToPixels(10);
	const legendSize = attrs.size ?? 10;
	const legendDevice =
		columnDevice ??
		(options.calcPrint && (comboKeys || placeholder || model.type === 'histogram')
			? calcChartDrawingScale(frame.width, frame.height)
			: undefined);
	const legendTypography = legendDevice
		? {
				...attrs,
				...calcChartDeviceText(
					legendSize,
					Math.round(legendSize),
					legendDevice,
					!!(placeholder || model.type === 'histogram'),
				),
			}
		: attrs;
	// Calc reserves a fixed line length and derives the key height from the legend font.
	// Combined charts exclude both end coordinates when painting the key.
	const keyHeight = measuredKeys ? calcChartTickPosition(size * 0.6) : undefined;
	const keyWidth = wordScatter
		? chartPointsToPixels(19.2)
		: measuredLineKeys
			? ((entries.some(({ lineSeries }) => lineSeries?.stroke?.dash) ? 1600 : 800) -
					(comboKeys ? 2 : 0)) *
				CSS_PX_PER_HUNDREDTH_MM
			: placeholder
				? calcChartTickPosition((attrs.size ?? 10) * 0.6)
				: lineKeys
					? 30
					: (keyHeight ?? 8);
	if (printHorizontalLegend(model, area, printEntries, out, options, bounds)) {
		const reserve = rowH + 4;
		return { ...area, y: area.y + (pos === 't' ? reserve : 0), h: area.h - reserve };
	}
	if (pos === 't' || pos === 'b') {
		const calcSpacing = options.calcPrint;
		const usePrintFont = placeholder || lineKeys || columnKeys;
		const metrics =
			usePrintFont && options.measureLegendText
				? { ...options, measureText: options.measureLegendText }
				: options;
		const labelGap = measuredKeys
			? Math.max(100 * CSS_PX_PER_HUNDREDTH_MM, calcChartTickPosition(size * 0.22))
			: calcSpacing
				? 3.8
				: 4;
		const entryGap = measuredKeys
			? Math.max(100 * CSS_PX_PER_HUNDREDTH_MM, calcChartTickPosition(size * 0.66))
			: calcSpacing
				? 8
				: 0;
		const widths = entries.map((e) =>
			Math.min(
				(placeholder
					? calcChartPrintAdvances(e.label, attrs, options).length
					: chartTextWidth(e.label, attrs, metrics)) +
					keyWidth +
					(calcSpacing ? labelGap : 12),
				area.w / 2,
			),
		);
		const total = widths.reduce((a, b) => a + b, 0) + entryGap * (widths.length - 1);
		// Each column key and its following space share an edge on the drawing grid.
		const entryInset = columnDevice || placeholder ? CSS_PX_PER_HUNDREDTH_MM : 0;
		let x = area.x + Math.max(0, (area.w - total) / 2) - entryInset;
		const y =
			(pos === 't' ? area.y + 4 : area.y + area.h - rowH + 4) +
			(calcSpacing ? 5.4 : 0) +
			(columnKeys || comboKeys ? 2 * CSS_PX_PER_HUNDREDTH_MM : 0);
		bounds.box = { x: x - 4, y: y - 4, w: Math.min(total, area.w) + 8, h: rowH + 4 };
		out.push(
			chartAreaRect(model, 'legend', {
				x: x - 4,
				y: y - 4,
				w: Math.min(total, area.w) + 8,
				h: rowH + 4,
			}),
		);
		entries.forEach((e, i) => {
			const w = widths[i] ?? 0;
			out.push(
				placeholder
					? rect(x, y - 1, keyWidth, keyWidth, e.color)
					: legendKey(e, x, y + (8 - (keyHeight ?? 8)) / 2, keyWidth, keyHeight),
			);
			const label = fitChartText(
				e.label,
				calcSpacing ? area.w / 2 - keyWidth - labelGap : w - keyWidth - 8,
				attrs,
				metrics,
			);
			const typography =
				measuredKeys && !legendDevice
					? { ...attrs, size: calcChartFontSize(size) }
					: legendTypography;
			const textX = x + (keyWidth + labelGap) * (comboKeys ? 1 : (legendDevice?.x ?? 1));
			const textY = y + (placeholder ? 7.5 : 8);
			const baseline =
				comboKeys && legendDevice
					? calcChartTickPosition(textY / legendDevice.y) * legendDevice.y
					: textY;
			const labelX =
				placeholder && legendDevice
					? calcChartTickPosition(textX / legendDevice.x) * legendDevice.x
					: textX;
			out.push(text(labelX, baseline, label, typography));
			x += w + entryGap - (comboKeys ? CSS_PX_PER_HUNDREDTH_MM : entryInset);
		});
		return pos === 't'
			? { x: area.x, y: area.y + rowH + 4, w: area.w, h: area.h - rowH - 4 }
			: { x: area.x, y: area.y, w: area.w, h: area.h - rowH - 4 };
	}
	const labelInset = wordScatter ? keyWidth + size * 0.23 : 12;
	const width = Math.min(
		area.w * 0.35,
		extentOf(entries.map((e) => chartTextWidth(e.label, attrs, options))).max +
			(wordScatter ? labelInset + chartPointsToPixels(4.2) : keyWidth + 14),
	);
	if (options.powerpointPrint?.measureText && !hasManualLayoutFields(model.legendLayout)) {
		const metrics = { ...options, measureText: options.powerpointPrint.measureText };
		const key = Math.max(chartPointsToPixels(5.5), size / 2);
		const gap = size * 0.23;
		const step = size * 1.8;
		const widest = Math.max(...entries.map(({ label }) => chartTextWidth(label, attrs, metrics)));
		const height = entries.length * step;
		const x =
			pos === 'l'
				? area.x + chartPointsToPixels(5)
				: area.x + area.w - widest - key - gap - chartPointsToPixels(3);
		const baseline =
			pos === 'tr'
				? area.y + chartPointsToPixels(13.4)
				: area.y + (area.h - height) / 2 + size * 1.25;
		const box = { x, y: baseline - size, w: widest + key + gap, h: height };
		if (box.w < area.w / 2 && height < area.h) {
			bounds.box = box;
			out.push(chartAreaRect(model, 'legend', box));
			entries.forEach(({ label, color }, index) => {
				const y = baseline + index * step;
				out.push(rect(x, y - key - size * 0.04, key, key, color));
				out.push(text(x + key + gap, y, label, attrs));
			});
			return {
				...area,
				x: area.x + (pos === 'l' ? width + 8 : 0),
				w: area.w - width - 8,
			};
		}
	}
	const height = entries.length * rowH;
	const x = pos === 'l' ? area.x + 4 : area.x + area.w - width;
	const y0 = pos === 'tr' ? area.y + 4 : area.y + Math.max(0, (area.h - height) / 2);
	bounds.box = { x: x - 4, y: y0, w: width + 4, h: Math.min(height, area.y + area.h - y0) };
	out.push(
		chartAreaRect(model, 'legend', {
			x: x - 4,
			y: y0,
			w: width + 4,
			h: Math.min(height, area.y + area.h - y0),
		}),
	);
	entries.forEach((e, i) => {
		const y = y0 + i * rowH;
		if (y + rowH > area.y + area.h + 2) return;
		const baseline = y + (wordScatter ? rowH - size / 3 : 11);
		if (wordScatter && e.series) {
			const center = baseline - size * 0.29;
			if (e.series.showLine !== false) {
				const stroke = e.series.stroke ?? { color: e.color, width: 2 };
				out.push(
					`<line x1="${x}" x2="${x + keyWidth}" y1="${center}" y2="${center}" ${strokeAttributes(stroke)}/>`,
				);
			}
			if (e.series.marker)
				out.push(
					chartSeriesMarkerSvg(
						{ color: e.color, marker: e.series.marker },
						0,
						x + keyWidth / 2,
						center,
					),
				);
		} else out.push(legendKey(e, x, y + 3, keyWidth, keyHeight));
		out.push(
			text(
				legendDevice && (placeholder || model.type === 'histogram')
					? (calcChartTickPosition(x / legendDevice.x) + keyWidth + 4 - CSS_PX_PER_HUNDREDTH_MM) *
							legendDevice.x
					: x + (wordScatter ? labelInset : (keyWidth + 4) * (legendDevice?.x ?? 1)),
				baseline,
				fitChartText(e.label, width - keyWidth - 8, attrs, options),
				legendTypography,
			),
		);
	});
	return pos === 'l'
		? { x: area.x + width + 8, y: area.y, w: area.w - width - 8, h: area.h }
		: { x: area.x, y: area.y, w: area.w - width - 8, h: area.h };
}
