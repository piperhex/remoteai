import type { ChartManualLayout } from '../manual-layout';
import type { ChartAppearanceEntry } from './chart-appearance';
import { chartPointsToPixels, chartTypeface } from './chart-appearance';
import { strokeOf, type ChartStrokeView } from './chart-view-analysis';
// Resolves the data labels of a series into the text and placement the painters draw: the
// point > series > group cascade of `c:dLbls` over the series' categories and values.
import { composeDataLabelText, resolveDataLabelFlags } from '../data-label-text';
import { formatAxisValue } from './chart-scale';
import type { ChartSeriesView, ChartViewModel } from './chart-view';
import type {
	ChartSummaryDataLabels,
	ChartSummarySeries,
	ChartSummaryLabelLevel,
	ChartThemePalette,
} from './summary';

/** One point's label: what it says, where it sits and the colour its number format asks for. */
export interface ChartLabelView {
	layout?: ChartManualLayout;
	showLeaderLines?: boolean;
	leaderLine?: ChartStrokeView;
	text: string;
	textBox?: NonNullable<ChartSummaryLabelLevel['textBox']>;
	/** `c:dLblPos` of the point, else the series, else the group; absent for the chart's default. */
	position?: string;
	color?: string;
	textStyle?: ChartAppearanceEntry;
}

/** The labels of a series by point index; a hole means the point shows none. */
export type SeriesLabelViews = (ChartLabelView | undefined)[];

function labelsOf(
	source: ChartSummaryDataLabels,
	view: ChartSeriesView,
	categories: string[],
	numberFormat: string | undefined,
	theme: ChartThemePalette,
	resolveColor: (
		color: import('../../drawingml/types').DrawingColor | undefined,
	) => string | undefined,
	wordAxes: boolean,
	leaderFallback: ChartStrokeView,
): SeriesLabelViews | undefined {
	const { chart, series, points } = source;
	if ((series?.deleted ?? chart?.deleted) === true) return undefined;
	// A percentage is a share of the series' total, which only a pie or doughnut offers.
	const percentBase = view.values.reduce<number>(
		(sum, v) => sum + (v === null ? 0 : Math.abs(v)),
		0,
	);
	const out: SeriesLabelViews = [];
	let any = false;
	view.values.forEach((value, i) => {
		const point = points?.[i];
		if (value === null || point?.deleted === true) return;
		const position = point?.position ?? series?.position ?? chart?.position;
		const textProperties = { ...chart?.textStyle, ...series?.textStyle, ...point?.textStyle };
		const {
			textColor,
			fontRef,
			textEffectsXml: _effects,
			typeface: _typeface,
			...textStyle
		} = textProperties;
		const color = resolveColor(textColor ?? fontRef?.color);
		const typeface = chartTypeface(textProperties, theme);
		const format = [point, series, chart].find((entry) => entry?.numberFormat !== undefined);
		const labelFormat = format?.numberFormatSourceLinked
			? (numberFormat ?? format.numberFormat)
			: format?.numberFormat;
		const x = view.xValues?.[i];
		const category = x === undefined || x === null ? categories[i] : formatAxisValue(x);
		let built: { text: string; color?: string | undefined } | undefined;
		if (point?.text !== undefined) built = { text: point.text };
		else {
			const flags = resolveDataLabelFlags({
				...(point ? { point } : {}),
				...(series ? { series } : {}),
				...(chart ? { chart } : {}),
			});
			built = composeDataLabelText({
				flags,
				seriesName: view.name,
				category,
				value,
				numberFormat: labelFormat ?? numberFormat,
				percentBase,
				bubbleSize: view.sizes?.[i] ?? undefined,
				formatValue: (v, code) => formatAxisValue(v, false, wordAxes ? code : undefined),
				formatBubbleSize: (size) => formatAxisValue(size),
			});
		}
		if (!built) return;
		const layout = point?.layout;
		const textBox = { ...chart?.textBox, ...series?.textBox, ...point?.textBox };
		const showLeaderLines = series?.showLeaderLines ?? chart?.showLeaderLines;
		const leaderLine = strokeOf(
			series?.leaderLine ?? chart?.leaderLine,
			leaderFallback,
			resolveColor,
		) ?? { color: 'none', width: 0 };
		any = true;
		out[i] = {
			text: built.text,
			...(Object.keys(textProperties).length === 0
				? {}
				: {
						textStyle: {
							...textStyle,
							...(color === undefined ? {} : { color }),
							...(typeface === undefined ? {} : { typeface }),
						},
					}),
			...(Object.keys(textBox).length ? { textBox } : {}),
			...(layout ? { layout } : {}),
			...(showLeaderLines !== undefined ? { showLeaderLines } : {}),
			...(leaderLine ? { leaderLine } : {}),
			...(position ? { position } : {}),
			...(built.color ? { color: built.color } : {}),
		};
	});
	return any ? out : undefined;
}

/** Gives every series of the model (and of its further groups) the labels its summary asks for. */
export function applyDataLabels(
	model: ChartViewModel,
	sources: readonly ChartSummarySeries[],
	extra: readonly { series: readonly ChartSummarySeries[] }[],
	theme: ChartThemePalette,
	resolveColor: (
		color: import('../../drawingml/types').DrawingColor | undefined,
	) => string | undefined,
	{ wordAxes = false, wordPieLayout = false }: { wordAxes?: boolean; wordPieLayout?: boolean } = {},
): void {
	const leaderFallback: ChartStrokeView =
		wordPieLayout && model.type === 'pie' && model.view3D
			? { color: '#000000', width: chartPointsToPixels(1) }
			: { color: '#94a3b8', width: 0.75 };
	const apply = (source: ChartSummarySeries | undefined, view: ChartSeriesView): void => {
		if (!source?.dataLabels) return;
		const labels = labelsOf(
			source.dataLabels,
			view,
			model.categories,
			source.numberFormat,
			theme,
			resolveColor,
			wordAxes,
			leaderFallback,
		);
		if (labels) view.labels = labels;
	};
	model.series.forEach((view, i) => apply(sources[i], view));
	model.extraGroups?.forEach((group, g) =>
		group.series.forEach((view, i) => apply(extra[g]?.series[i], view)),
	);
}
