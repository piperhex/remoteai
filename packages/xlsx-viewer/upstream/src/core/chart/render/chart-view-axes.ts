import type { ChartAxis, ChartShapeProperties } from '../model';
import type { DrawingColor } from '../../drawingml/types';
import { EMU_PER_PIXEL } from '../../units/constants';
import { computeLogValueRange, withAxisBounds } from '../axis-range';
import { axisTargetIntervals, niceAxisStep } from '../axis-nice';
import { generateAxisTicks, generateMinorAxisTicks } from '../axis-ticks';
import type { ChartAxisOptions, ChartAxisRange } from '../axis-range-types';
import { niceScale, type AxisScale } from './chart-scale';
import type { ChartSummary, ChartSummarySeries, ChartThemePalette } from './summary';
import type { ChartViewModel } from './chart-view';
import { chartAxisTitleText } from './chart-title-text';
import { valueAxis } from './chart-value-axis';

export interface ChartAxisPaint {
	color?: string;
	width?: number;
	dash?: string;
}
export interface ChartAxisView {
	source: ChartAxis;
	numberFormatCode?: string;
	wordAxes?: boolean;
	title?: NonNullable<ReturnType<typeof chartAxisTitleText>>;
	range: ChartAxisRange;
	minorTicks: number[];
	line: ChartAxisPaint;
	majorGrid: ChartAxisPaint;
	minorGrid: ChartAxisPaint;
}
export interface ChartAxesView {
	category?: ChartAxisView;
	value?: ChartAxisView;
	secondary?: ChartAxisView;
}

/** A normalised position shared by the SVG painters, including reversed and log axes. */
export function chartAxisRatio(value: number, scale: AxisScale, axis?: ChartAxisView): number {
	const range = axis?.range;
	const ratio = range?.logScale
		? Math.log(Math.max(value, range.min) / range.min) / Math.log(range.max / range.min)
		: (value - scale.min) / (scale.max - scale.min || 1);
	return range?.reverseOrder ? 1 - ratio : ratio;
}

export function chartAxisLabels(axis?: ChartAxisView): boolean {
	return axis?.source.deleted !== true && axis?.source.tickLabelPosition !== 'none';
}

/**
 * Whether value-axis tick labels sit at the high end of the category axis, as PowerPoint draws
 * them: `nextTo` and `low` at its low end and `high` at its high end, after the category
 * orientation (a reversed, `maxMin`, category axis swaps the two ends).
 */
export function valueTickLabelsAtCategoryHighEnd(
	tickLabelPosition: string | undefined,
	categoriesReversed: boolean | undefined,
): boolean {
	return (tickLabelPosition === 'high') !== !!categoriesReversed;
}

/** Whether the horizontal value axis crosses the category axis at the top of the plot. */
export function horizontalValueAxisAtTop(axes?: ChartAxesView): boolean {
	return (axes?.value?.source.crosses === 'max') !== !!axes?.category?.range.reverseOrder;
}

/** {@link valueTickLabelsAtCategoryHighEnd} for the axes of a chart view model. */
export function valueLabelsAtCategoryHighEnd(axes?: ChartAxesView, horizontal = false): boolean {
	const position = axes?.value?.source.tickLabelPosition;
	if (horizontal && (position === undefined || position === 'nextTo')) {
		return horizontalValueAxisAtTop(axes);
	}
	return valueTickLabelsAtCategoryHighEnd(position, axes?.category?.range.reverseOrder);
}

function options(axis: ChartAxis): ChartAxisOptions {
	return {
		...axis.scaling,
		...(axis.scaling.logBase === undefined ? {} : { logScale: true }),
		...(axis.majorUnit === undefined ? {} : { majorUnit: axis.majorUnit }),
		...(axis.minorUnit === undefined ? {} : { minorUnit: axis.minorUnit }),
	};
}

/** Bind parsed axes by plot-group IDs, never by their incidental XML order. */
export function applyChartAxes(
	model: ChartViewModel,
	chart: ChartSummary,
	theme: ChartThemePalette,
	color: (value: DrawingColor | undefined) => string | undefined,
	powerpointPlotHeight?: number,
	wordAxes = false,
): void {
	if (!chart.axes?.length) return;
	const axes = chart.axes;
	const linked = axes.filter((axis) => axis.id !== undefined && chart.axisIds?.includes(axis.id));
	const candidates = linked.length ? linked : axes;
	const xy = model.type === 'scatter' || model.type === 'bubble';
	const value =
		candidates.find((axis) => axis.kind === 'val' && !['b', 't'].includes(axis.position ?? '')) ??
		candidates.find((axis) => axis.kind === 'val');
	const category = candidates.find((axis) =>
		xy ? axis.kind === 'val' && axis !== value : axis.kind === 'cat' || axis.kind === 'date',
	);
	const secondary = axes.find((axis) => axis.kind === 'val' && axis !== value && axis !== category);
	const paint = (shape?: ChartShapeProperties): ChartAxisPaint => {
		const ln = shape?.line;
		const fill = ln?.fill;
		const resolved =
			fill?.kind === 'none' ? 'none' : color(fill?.kind === 'solid' ? fill.color : undefined);
		return {
			...(resolved === undefined ? {} : { color: resolved }),
			...(ln?.widthEmu === undefined ? {} : { width: ln.widthEmu / EMU_PER_PIXEL }),
			...(ln?.dash === undefined ? {} : { dash: ln.dash }),
		};
	};
	const bind = (
		axis: ChartAxis,
		scale?: AxisScale,
		values?: (number | null)[],
		series?: readonly ChartSummarySeries[],
	): ChartAxisView => {
		const opts = options(axis);
		const fixedWordMax =
			wordAxes &&
			axis === value &&
			!opts.logScale &&
			opts.max === undefined &&
			opts.majorUnit !== undefined &&
			!model.extraGroups?.length &&
			['bar', 'column', 'line', 'area'].includes(model.type) &&
			model.grouping !== 'percentStacked'
				? valueAxis(model, true, opts.majorUnit).max
				: undefined;
		const automaticMax = fixedWordMax ?? scale?.max ?? 1;
		const automatic: ChartAxisRange = opts.logScale
			? computeLogValueRange(
					[{ values: values ?? [] }],
					opts.logBase && Number.isFinite(opts.logBase) && opts.logBase > 1 ? opts.logBase : 10,
				)
			: {
					min: scale?.min ?? 0,
					max: automaticMax,
					span: automaticMax - (scale?.min ?? 0),
					...(scale ? { majorUnit: scale.majorUnit } : {}),
				};
		const logBase = automatic.logBase;
		const range = withAxisBounds(automatic, opts, logBase);
		if (
			powerpointPlotHeight !== undefined &&
			opts.majorUnit === undefined &&
			!range.logScale &&
			(opts.min !== undefined || opts.max !== undefined)
		)
			range.majorUnit = niceAxisStep(range.span / axisTargetIntervals(powerpointPlotHeight));
		const format = axis.numberFormat;
		const numberFormatCode =
			(format?.sourceLinked
				? series?.find((item) => item.numberFormat)?.numberFormat
				: undefined) ?? format?.formatCode;
		if (scale) {
			scale.min = range.min;
			scale.max = range.max;
			// A fixed bound changes the span, and numeric scatter axes still use a round
			// automatic major unit. Preserve the bounds and take only the computed unit.
			if (xy && !range.logScale && range.majorUnit === undefined && opts.majorUnit === undefined)
				range.majorUnit = niceScale(range.min, range.max, { noZero: true }).majorUnit;
			scale.ticks = generateAxisTicks(range, opts, 5);
		}
		const title = chartAxisTitleText(axis.title, chart, theme);
		return {
			source: axis,
			...(wordAxes ? { wordAxes } : {}),
			...(numberFormatCode === undefined ? {} : { numberFormatCode }),
			...(title ? { title } : {}),
			range,
			minorTicks: generateMinorAxisTicks(range, opts),
			line: paint(axis.spPr),
			majorGrid: paint(axis.majorGridlinesSpPr),
			minorGrid: paint(axis.minorGridlinesSpPr),
		};
	};
	const out: ChartAxesView = {};
	if (value)
		out.value = bind(
			value,
			model.valueAxis,
			[
				...model.series,
				...(model.extraGroups?.filter((g) => !g.secondary).flatMap((g) => g.series) ?? []),
			].flatMap((s) => s.values),
			[
				...chart.series,
				...(chart.extraGroups
					?.filter((group) => !group.secondary)
					.flatMap((group) => group.series) ?? []),
			],
		);
	if (category)
		out.category = bind(
			category,
			model.xAxis ?? {
				min: 0,
				max: Math.max(1, model.categories.length - 1),
				majorUnit: 1,
				ticks: [],
			},
			model.series.flatMap((s) => s.xValues ?? []),
		);
	if (secondary)
		out.secondary = bind(
			secondary,
			model.secondaryAxis,
			model.extraGroups
				?.filter((g) => g.secondary)
				.flatMap((g) => g.series.flatMap((s) => s.values)),
			chart.extraGroups?.filter((group) => group.secondary).flatMap((group) => group.series),
		);
	model.axes = out;
}
