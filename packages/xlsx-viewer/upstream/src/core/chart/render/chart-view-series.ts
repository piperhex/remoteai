import { seriesMarkerViews } from './chart-view-markers';
// Resolving one summary series into its painter view: live or cached values, its name and the
// colour chosen from its DrawingML paint, the host colour, the colour style or the theme. Shared by
// the first chart group and the groups a combination chart layers over it.
import { chartPaletteSeriesColor, findChartColorPalette } from '../color-palettes';
import { resolveDrawingColor } from '../../drawingml/drawing-color';
import { drawingColorCss } from '../../drawingml/drawing-color-css';
import { resolveDrawingShadowXml } from '../../drawingml/drawing-shadow';
import { resolveChartGradient, type ChartGradientFill } from '../gradient-definition';
import {
	chartPicturePaint,
	type ChartPicturePaint,
	type ChartPictureSource,
} from './chart-picture-paint';
import { autoSeriesColor, chartColorScheme } from './chart-colors';
import { strokeOf, analysisView } from './chart-view-analysis';
import type { ChartSeriesView } from './chart-view';
import type { ChartSummary, ChartSummarySeries, ChartThemePalette } from './summary';

/** A value a series reference resolves to: a number, text, boolean, blank or an error value. */
export type ChartRefValue = number | string | boolean | null | { readonly error: string };

export type EvaluateRef = (ref: string) => ChartRefValue[];

/** How a host resolves live references and its own legacy series colours. */
export interface ChartViewOptions<S extends ChartSummarySeries> {
	/** Live values of a series reference; cached values are used when absent or empty. */
	evaluateRef?: EvaluateRef;
	/** A host colour for the series, used after its DrawingML paint and before the palette. */
	seriesColor?: (series: S, index: number) => string | undefined;
	/** The URL of a picture fill's relationship id; picture fills are not painted without it. */
	pictureSource?: ChartPictureSource;
	/** Use Word's automatic value-axis scale on standard area charts. */
	wordAreaAxis?: boolean;
	/** Apply Word's number formatting and automatic axis bounds. */
	wordAxes?: boolean;
	/** Apply Word's default leader stroke to 3-D pie labels. */
	wordPieLayout?: true;
	/** Available plot height for PowerPoint print's automatic ticks on a manually bounded axis. */
	powerpointPlotHeight?: number;
}

const isRefError = (value: unknown): value is { readonly error: string } =>
	typeof value === 'object' && value !== null && 'error' in value;

export function toText(value: ChartRefValue): string {
	if (value === null) return '';
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
	if (isRefError(value)) return value.error;
	return String(value);
}

export const toNumber = (value: ChartRefValue): number | null =>
	typeof value === 'number' && Number.isFinite(value) ? value : null;

export function resolveRef(
	ref: string | undefined,
	evaluateRef: EvaluateRef,
): ChartRefValue[] | undefined {
	if (!ref) return undefined;
	try {
		const values = evaluateRef(ref);
		return values.length ? values : undefined;
	} catch {
		return undefined;
	}
}

function seriesName(series: ChartSummarySeries, index: number, evaluateRef: EvaluateRef): string {
	const fromRef = resolveRef(series.nameRef, evaluateRef)
		?.map(toText)
		.filter((t) => t !== '')
		.join(' ');
	return fromRef || series.name || `Series${index + 1}`;
}

/** What resolving a chart's series needs: the theme, colour style and reference evaluator. */
export interface SeriesContext<S extends ChartSummarySeries> {
	theme: ChartThemePalette;
	scheme: Readonly<Record<string, string>>;
	palette: ReturnType<typeof findChartColorPalette>;
	evaluateRef: EvaluateRef;
	seriesColor: ChartViewOptions<S>['seriesColor'];
	drawingColor: (color: ChartSummarySeries['drawingColor']) => string | undefined;
	gradient: (fill: ChartSummarySeries['fill']) => ChartGradientFill | undefined;
	picture: (
		fill: ChartSummarySeries['fill'],
		stack?: boolean,
		stackUnit?: number,
	) => ChartPicturePaint | undefined;
}

export function seriesContext<S extends ChartSummarySeries>(
	chart: Pick<ChartSummary<S>, 'colorPalette'>,
	theme: ChartThemePalette,
	options: ChartViewOptions<S>,
): SeriesContext<S> {
	const scheme = chartColorScheme(theme) as Readonly<Record<string, string>>;
	// Own slots only, so a `schemeClr` named `constructor` is an unknown colour.
	const resolver = {
		scheme: (name: string) => (Object.hasOwn(scheme, name) ? scheme[name] : undefined),
	};
	return {
		theme,
		scheme,
		palette:
			chart.colorPalette === undefined ? undefined : findChartColorPalette(chart.colorPalette),
		evaluateRef: options.evaluateRef ?? (() => []),
		seriesColor: options.seriesColor,
		drawingColor: (color) =>
			color &&
			drawingColorCss(resolveDrawingColor(color, resolver, { transformOrder: 'document' })),
		gradient: (fill) =>
			fill?.kind === 'gradient'
				? resolveChartGradient(fill, (color) =>
						resolveDrawingColor(color, resolver, { transformOrder: 'document' }),
					)
				: undefined,
		picture: (fill, stack, unit) => chartPicturePaint(fill, options.pictureSource, stack, unit),
	};
}

/**
 * One series' view. `index` is its position among all series of the chart (it picks the automatic
 * colour) and `total` the count of all of them (the colour style spreads over it).
 */
export function seriesView<S extends ChartSummarySeries>(
	ctx: SeriesContext<S>,
	s: ChartSummarySeries,
	index: number,
	total: number,
	categoriesOf: (cats: ChartRefValue[]) => void,
): ChartSeriesView {
	const { theme, scheme, palette, evaluateRef } = ctx;
	const values = (resolveRef(s.valuesRef, evaluateRef)?.map(toNumber) ??
		s.values.map(toNumber)) as (number | null)[];
	const categoryValues = resolveRef(s.categoriesRef, evaluateRef) ?? s.categories;
	categoriesOf(categoryValues);
	const paletteColor = palette && chartPaletteSeriesColor(palette, index, total, scheme);
	const color =
		s.fill?.kind === 'none'
			? 'none'
			: (ctx.drawingColor(s.fill?.kind === 'solid' ? s.fill.color : s.drawingColor) ??
				ctx.seriesColor?.(s as S, index) ??
				paletteColor ??
				autoSeriesColor(theme, index));
	const view: ChartSeriesView = {
		name: seriesName(s, index, evaluateRef),
		values,
		color,
		sourceIndex: index,
	};
	if (s.hidden !== undefined) view.hidden = s.hidden;
	if (s.boxWhisker) {
		view.boxWhisker = s.boxWhisker;
		view.boxCategories = categoryValues.map(toText);
	}
	if (s.numberFormat !== undefined) view.numberFormat = s.numberFormat;
	if (s.showLine !== undefined) view.showLine = s.showLine;
	if (s.smooth !== undefined) view.smooth = s.smooth;
	if (s.barShape !== undefined) view.barShape = s.barShape;
	if (s.explosion !== undefined) view.explosion = s.explosion;
	if (s.pointExplosions !== undefined) view.pointExplosions = s.pointExplosions;
	if (s.line)
		view.stroke = strokeOf(s.line, { color, width: 2.25 }, ctx.drawingColor) ?? {
			color: 'none',
			width: 0,
		};
	if (s.pointLines) {
		const inherited = view.stroke?.width ? view.stroke : { color, width: 1 };
		view.pointStrokes = Object.fromEntries(
			Object.entries(s.pointLines).map(([index, line]) => [
				index,
				strokeOf(line, inherited, ctx.drawingColor) ?? { color: 'none', width: 0 },
			]),
		);
	}
	// Own slots only, as in seriesContext.
	const shadow = resolveDrawingShadowXml(s.effectsXml, {
		scheme: (name) => (Object.hasOwn(scheme, name) ? scheme[name] : undefined),
	});
	if (shadow) view.shadow = shadow;
	const resolvedGradient = ctx.gradient(s.fill);
	if (resolvedGradient) view.gradient = resolvedGradient;
	const points = Object.fromEntries(
		Object.entries(s.pointFills ?? {}).flatMap(([key, fill]) => {
			const value = ctx.gradient(fill);
			return value ? [[key, value]] : [];
		}),
	);
	if (Object.keys(points).length) view.pointGradients = points;
	const picture = ctx.picture(s.fill, s.pictureStack, s.pictureStackUnit);
	if (picture) view.picture = picture;
	const pictures = Object.fromEntries(
		Object.entries(s.pointFills ?? {}).flatMap(([key, fill]) => {
			const value = ctx.picture(fill, s.pictureStack, s.pictureStackUnit);
			return value ? [[key, value]] : [];
		}),
	);
	if (Object.keys(pictures).length) view.pointPictures = pictures;
	Object.assign(
		view,
		analysisView(s, color, ctx.drawingColor),
		seriesMarkerViews(s, ctx.drawingColor),
	);
	return view;
}
