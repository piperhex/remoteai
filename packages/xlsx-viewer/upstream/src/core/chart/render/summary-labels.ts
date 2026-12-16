// The data labels of a summary series: the three cascade levels of `c:dLbls` (group, series,
// point) as the painter needs them, read from a parsed chart part.
import type {
	ChartDataLabelOptions,
	ChartDataLabels,
	ChartSpaceSeries,
	ChartDataLabel,
} from '../model-series';
import { resolveDataLabelFlags } from '../data-label-text';
import { parseChartFragment } from '../xml-fragment';
import { first, NS } from '../../xml/index';
import { parseDrawingBodyProperties } from '../../drawingml/read-text-body';
import type { ChartSummaryDataLabels, ChartSummaryLabelLevel } from './summary';
import { chartRunStyle } from './chart-title-text';

function level(
	options: ChartDataLabelOptions &
		Partial<
			Pick<ChartDataLabel, 'layout'> & Pick<ChartDataLabels, 'showLeaderLines' | 'leaderLines'>
		>,
	custom?: { text?: string | undefined },
): ChartSummaryLabelLevel {
	const out: ChartSummaryLabelLevel = {};
	if (options.layout) out.layout = options.layout;
	const body = options.txPr;
	const properties = body?.sourceXml
		? parseDrawingBodyProperties(first(parseChartFragment('txPr', body.sourceXml), 'bodyPr', NS.a))
		: undefined;
	if (properties?.wrap || properties?.verticalOverflow || body?.insetsEmu)
		out.textBox = {
			...(properties?.wrap && { wrap: properties.wrap }),
			...(properties?.verticalOverflow && { verticalOverflow: properties.verticalOverflow }),
			...(body?.insetsEmu && { insetsEmu: body.insetsEmu }),
		};
	if (options.showLeaderLines !== undefined) out.showLeaderLines = options.showLeaderLines;
	if (options.leaderLines?.spPr?.line) out.leaderLine = options.leaderLines.spPr.line;
	if (options.deleted !== undefined) out.deleted = options.deleted;
	if (options.showValue !== undefined) out.showValue = options.showValue;
	if (options.showCategoryName !== undefined) out.showCategory = options.showCategoryName;
	if (options.showSeriesName !== undefined) out.showSeriesName = options.showSeriesName;
	if (options.showPercent !== undefined) out.showPercent = options.showPercent;
	if (options.showBubbleSize !== undefined) out.showBubbleSize = options.showBubbleSize;
	if (options.separator !== undefined) out.separator = options.separator;
	if (options.position) out.position = options.position;
	if (options.numberFormat?.formatCode) {
		out.numberFormat = options.numberFormat.formatCode;
		out.numberFormatSourceLinked = options.numberFormat.sourceLinked === true;
	}
	const defaults = options.txPr?.paragraphs[0]?.defaultProperties;
	if (defaults) out.textStyle = chartRunStyle(defaults);
	if (custom?.text !== undefined) out.text = custom.text;
	return out;
}

/** Whether the resolved switches or custom text enable this label. */
function shows(levels: ChartSummaryDataLabels, point?: ChartSummaryLabelLevel): boolean {
	const flags = resolveDataLabelFlags({ ...levels, ...(point ? { point } : {}) });
	return point?.text !== undefined || Object.values(flags).some((value) => value === true);
}

/**
 * The labels of one series: its own `c:dLbls` over the group's. Absent when neither level is
 * written or none of them switches anything on (Office writes an all-zero group level on every
 * chart it authors), which means the series shows no labels.
 */
export function summaryDataLabels(
	series: ChartSpaceSeries,
	group: ChartDataLabels | undefined,
): ChartSummaryDataLabels | undefined {
	const own = series.dataLabels;
	if (!own && !group) return undefined;
	const out: ChartSummaryDataLabels = {};
	if (group) out.chart = level(group);
	if (own) out.series = level(own);
	const points: Record<number, ChartSummaryLabelLevel> = {};
	// Group-level point overrides apply to each series. Series-level point properties win.
	for (const labels of [group, own]) {
		for (const label of labels?.labels ?? []) {
			if (label.index === undefined) continue;
			const previous = points[label.index];
			const current = level(label, label.tx);
			points[label.index] = {
				...previous,
				...current,
				...(previous?.textStyle || current.textStyle
					? { textStyle: { ...previous?.textStyle, ...current.textStyle } }
					: {}),
			};
		}
	}
	if (Object.keys(points).length) out.points = points;
	if (!shows(out) && !Object.values(points).some((point) => shows(out, point))) return undefined;
	return out;
}
