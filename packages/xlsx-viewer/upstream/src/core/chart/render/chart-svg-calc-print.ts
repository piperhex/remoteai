import { line, rect, text, type Rect } from './chart-svg-util';
import type { ChartViewModel } from './chart-view';
import { chartTextWidth, type ChartSvgOptions } from './chart-svg-text-metrics';
import { extentOf } from '../extent';
import { generateMinorAxisTicks } from '../axis-ticks';
import { niceScale, type AxisScale } from './chart-scale';
import { chartPointsToPixels } from './chart-appearance';
import { calcDrawingCoordinate, calcDrawingFontSize } from '../../drawingml/print-font-size';

export { calcDrawingFontSize as calcChartFontSize };

export const CALC_CHART_MARGIN = 0.02;
export const CSS_PX_PER_HUNDREDTH_MM = 96 / 2540;
export const CALC_CHART_PRINTER_PIXEL = 96 / 720;
export const CALC_AXIS_LABEL_GAP = 100 * CSS_PX_PER_HUNDREDTH_MM;
export const CALC_EXTENDED_VALUE_LABEL_GAP = 250 * CSS_PX_PER_HUNDREDTH_MM;
export const CALC_EXTENDED_AXIS_COLOR = '#8B8B8B';
export const CALC_EXTENDED_AXIS_STROKE = 35 * CSS_PX_PER_HUNDREDTH_MM;
const CALC_CHART_OUTLINE_UNITS = 26;
const PDF_MILLIPOINT = chartPointsToPixels(0.001);

export function calcColumnChart(model: ChartViewModel, options?: ChartSvgOptions): boolean {
	return (
		!!options?.calcPrint &&
		model.type === 'column' &&
		!model.horizontal &&
		!model.extraGroups?.length
	);
}

/** The Calc axis drawing model stores tick anchor coordinates in whole hundredths of a millimeter. */
export function calcChartTickPosition(pixels: number): number {
	return Math.trunc(pixels / CSS_PX_PER_HUNDREDTH_MM) * CSS_PX_PER_HUNDREDTH_MM;
}

export function calcHorizontalAxisBaseline(bottom: number, fontSize: number): number {
	return (
		calcChartTickPosition(bottom) + calcChartTickPosition(fontSize * 0.92) + CALC_AXIS_LABEL_GAP
	);
}

export function calcChartLayoutFontSize(size: number, titleLayout: boolean): number {
	const screen = Math.round(size);
	// The title's edit-engine layout is carried from the screen grid to the printer.
	return titleLayout
		? Math.floor(screen / CALC_CHART_PRINTER_PIXEL) * CALC_CHART_PRINTER_PIXEL
		: screen;
}

/** Calc lays chart labels out at an integral screen font size before printing them. */
export function calcChartPrintAdvances(
	label: string,
	attrs: NonNullable<Parameters<typeof text>[3]>,
	options: ChartSvgOptions,
	titleLayout = false,
) {
	const size = attrs.size ?? 10;
	const measure = options.measureLegendText
		? { ...options, measureText: options.measureLegendText }
		: options;
	return {
		size: calcDrawingFontSize(size),
		length: chartTextWidth(
			label,
			{ ...attrs, size: calcChartLayoutFontSize(size, titleLayout) },
			measure,
		),
		proportionalPdfAdvances: true,
	};
}

/** The main chart title starts at the diagram margin plus 1.35 mm. */
export function calcChartTitleInset(frameHeight: number): number {
	return frameHeight * CALC_CHART_MARGIN + 135 * CSS_PX_PER_HUNDREDTH_MM - 4;
}

export const calcChartPlaceholder = (type: ChartViewModel['type']): boolean =>
	type === 'waterfall' || type === 'treemap' || type === 'sunburst';

/** The extended chart axes use centered tick marks, including subdivisions of the value scale. */
export function calcExtendedAxisTicks(
	plot: Rect,
	scale: AxisScale,
	value: (value: number) => number,
	zero: number,
	categoryIntervals: number,
): string {
	const majorHalf = 150 * CSS_PX_PER_HUNDREDTH_MM;
	const minorHalf = (majorHalf * 3) / 4;
	const stroke = [CALC_EXTENDED_AXIS_COLOR, CALC_EXTENDED_AXIS_STROKE] as const;
	const marks: string[] = [];
	for (let i = 0; i <= categoryIntervals; i++) {
		const x = plot.x + (i * plot.w) / categoryIntervals;
		marks.push(line(x, zero - majorHalf, x, zero + majorHalf, ...stroke));
		if (i < categoryIntervals) {
			const middle = x + plot.w / (2 * categoryIntervals);
			marks.push(line(middle, zero - minorHalf, middle, zero + minorHalf, ...stroke));
		}
	}
	const valueTick = (t: number, half: number) => {
		const y = value(t);
		return line(plot.x - half, y, plot.x + half, y, ...stroke);
	};
	const minor = generateMinorAxisTicks(
		{ min: scale.min, max: scale.max, span: scale.max - scale.min },
		{ majorUnit: scale.majorUnit, minorUnit: scale.majorUnit / 5 },
	);
	return (
		marks.join('') +
		line(plot.x, plot.y, plot.x, plot.y + plot.h, ...stroke) +
		scale.ticks.map((t) => valueTick(t, majorHalf)).join('') +
		minor.map((t) => valueTick(t, minorHalf)).join('')
	);
}

interface CalcChartDrawingScale {
	x: number;
	y: number;
	logicalFrame: boolean;
}

// The chart's visible outline expands the source range. The worksheet frame has inclusive edges.
export function calcChartDrawingScale(width: number, height: number) {
	const unit = CSS_PX_PER_HUNDREDTH_MM;
	const frameStroke = CALC_CHART_OUTLINE_UNITS * unit;
	const logicalFrame = [width, height].every(
		(extent) => Math.abs(extent - calcDrawingCoordinate(extent)) < 1e-7,
	);
	const scale = (extent: number) =>
		logicalFrame
			? Math.max(unit, extent - unit) / (extent + frameStroke)
			: Math.max(unit, extent - frameStroke - unit) / extent;
	return { x: scale(width), y: scale(height), logicalFrame };
}

/** The printer scales a whole-pixel font through the chart's local drawing geometry. */
export function calcChartDeviceText(
	size: number,
	layoutSize: number,
	scale: CalcChartDrawingScale,
	printerAdvances = false,
) {
	const printerHeight =
		Math.round((size * scale.y) / CALC_CHART_PRINTER_PIXEL) * CALC_CHART_PRINTER_PIXEL;
	const advanceHeight = printerHeight / (CSS_PX_PER_HUNDREDTH_MM * scale.y);
	const fontHeight = Math.round(advanceHeight);
	const drawnSize = fontHeight * CSS_PX_PER_HUNDREDTH_MM * scale.y;
	return {
		size: printerAdvances ? Math.round(drawnSize / PDF_MILLIPOINT) * PDF_MILLIPOINT : drawnSize,
		precisePosition: true,
		pdfDeviceFontSize: printerAdvances ? advanceHeight : fontHeight,
		pdfLayoutFontSize: layoutSize / CSS_PX_PER_HUNDREDTH_MM,
		pdfWidthScale: scale.x / scale.y,
		pdfPairPlacement: printerAdvances,
		roundPdfOrigin: scale.logicalFrame,
	};
}

export function calcChartDeviceLabel(
	label: string,
	attrs: NonNullable<Parameters<typeof text>[3]>,
	options: ChartSvgOptions,
	scale: CalcChartDrawingScale,
	printerAdvances = false,
) {
	const size = attrs.size ?? 10;
	return {
		...calcChartDeviceText(size, Math.round(size), scale, printerAdvances),
		length: calcDrawingCoordinate(calcChartPrintAdvances(label, attrs, options).length) * scale.x,
	};
}

export function calcChartPlaceholderSvg(
	width: number,
	height: number,
	options: ChartSvgOptions,
	centerOnFrame: boolean,
): string {
	const attrs = {
		anchor: 'middle',
		family: 'Liberation Serif, Times New Roman, serif',
		size: 13,
		fill: '#000000',
	} as const;
	const first = 'One or more chart types are unsupported in this version';
	const second = 'of LibreOffice';
	const scale = calcChartDrawingScale(width, height);
	const device = calcChartDeviceText(chartPointsToPixels(10), attrs.size, scale);
	const printAttrs = {
		...attrs,
		...device,
		size: Math.round(device.size / PDF_MILLIPOINT) * PDF_MILLIPOINT,
	};
	const textWidth = (label: string) =>
		calcChartTickPosition(chartTextWidth(label, attrs, options)) * scale.x;
	const messageWidth = textWidth(first) + 3 * CSS_PX_PER_HUNDREDTH_MM;
	const center = calcChartTickPosition(width / 2);
	const firstBaseline = calcChartTickPosition(height / 2 - 3);
	if (centerOnFrame) {
		const unit = CSS_PX_PER_HUNDREDTH_MM;
		const textLeft = (label: string) => {
			const textUnits = Math.floor(chartTextWidth(label, attrs, options) / unit) + 3;
			// Center the inclusive text box inside the visible chart outline.
			return (
				(Math.round(center / unit) +
					CALC_CHART_OUTLINE_UNITS / 2 -
					Math.floor((textUnits - 1) / 2)) *
				unit *
				scale.x
			);
		};
		return (
			rect(center - messageWidth / 2, height / 2 - 15, messageWidth, 30, '#FFFFFF') +
			text(textLeft(first), firstBaseline, first, { ...printAttrs, anchor: 'start' }) +
			text(textLeft(second), firstBaseline + 397 * unit * scale.y, second, {
				...printAttrs,
				anchor: 'start',
			})
		);
	}
	return (
		rect(center - messageWidth / 2, height / 2 - 15, messageWidth, 30, '#FFFFFF') +
		text(center, firstBaseline, first, { ...printAttrs, length: messageWidth }) +
		text(center, firstBaseline + 397 * CSS_PX_PER_HUNDREDTH_MM * scale.y, second, {
			...printAttrs,
			length: textWidth(second) + (centerOnFrame ? 3 : 2) * CSS_PX_PER_HUNDREDTH_MM,
		})
	);
}

/** Calc keeps the source-series axes visible around an unsupported waterfall. */
export function calcWaterfallAxes(model: ChartViewModel): ChartViewModel {
	const axis = model.axes?.value?.source;
	if (
		axis?.scaling.min !== undefined ||
		axis?.scaling.max !== undefined ||
		axis?.majorUnit !== undefined
	)
		return model;
	const values = model.series.flatMap(({ values }) =>
		values.filter((value): value is number => value !== null),
	);
	if (!values.length) return model;
	const { min, max } = extentOf(values);
	return { ...model, valueAxis: { ...niceScale(min, max), percent: false } };
}
