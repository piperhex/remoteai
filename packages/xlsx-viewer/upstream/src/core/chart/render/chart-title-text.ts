import type { DrawingTextParagraph, DrawingTextRun } from '../../drawingml/types';
import type { ChartTitle } from '../model-series';
import type { ChartStyleEntry } from '../style-definition';
import type { ChartSummary, ChartThemePalette } from './summary';
import { chartAppearance, type ChartAppearanceEntry } from './chart-appearance';

export interface ChartTitleText {
	paragraphs: (Pick<
		DrawingTextParagraph,
		'align' | 'lineSpacing' | 'spaceBefore' | 'spaceAfter'
	> & { runs: { text: string; appearance: ChartAppearanceEntry }[] })[];
}

export function chartRunStyle(run: Partial<DrawingTextRun>): Partial<ChartStyleEntry> {
	return {
		...(run.sizePt === undefined ? {} : { fontSize: run.sizePt }),
		...(run.bold === undefined ? {} : { bold: run.bold }),
		...(run.italic === undefined ? {} : { italic: run.italic }),
		...(run.underline === undefined ? {} : { underline: run.underline }),
		...(run.typeface === undefined ? {} : { typeface: run.typeface }),
		...(run.color === undefined ? {} : { textColor: run.color }),
	};
}

/** Resolve imported mixed text through the same chart/theme precedence as ordinary labels. */
export function chartTitleText(
	chart: ChartSummary,
	theme: ChartThemePalette,
	part: 'title' | 'axisTitle' = 'title',
	title = chart.title,
): ChartTitleText | undefined {
	const formatting = chart.formatting;
	const entry = formatting?.entries[part];
	const body = entry?.textBody;
	if (!formatting || !body || body.text !== title) return undefined;
	if (
		body.paragraphs.length === 1 &&
		body.paragraphs[0]!.runs.length <= 1 &&
		!body.text.includes('\n') &&
		!body.paragraphs[0]!.lineSpacing &&
		!body.paragraphs[0]!.spaceBefore &&
		!body.paragraphs[0]!.spaceAfter
	)
		return undefined;
	return {
		paragraphs: body.paragraphs.map((paragraph) => ({
			...(paragraph.align ? { align: paragraph.align } : {}),
			...(paragraph.lineSpacing ? { lineSpacing: paragraph.lineSpacing } : {}),
			...(paragraph.spaceBefore ? { spaceBefore: paragraph.spaceBefore } : {}),
			...(paragraph.spaceAfter ? { spaceAfter: paragraph.spaceAfter } : {}),
			runs: paragraph.runs.map((run) => {
				const direct = {
					sourceXml: '',
					...entry.textBodyStyle,
					...chartRunStyle(paragraph.defaultProperties ?? {}),
					...chartRunStyle(run),
				};
				const appearance =
					chartAppearance(
						{
							...chart,
							formatting: { ...formatting, entries: { ...formatting.entries, [part]: direct } },
						},
						theme,
					)?.[part] ?? {};
				return { text: run.text, appearance };
			}),
		})),
	};
}

export function chartAxisTitleText(
	title: ChartTitle | undefined,
	chart: ChartSummary,
	theme: ChartThemePalette,
) {
	if (!title?.text) return undefined;
	const body = title.tx?.rich;
	const paragraph = body?.paragraphs[0];
	const textBodyStyle = chartRunStyle(title.txPr?.paragraphs[0]?.defaultProperties ?? {});
	const entry: ChartStyleEntry = {
		sourceXml: '',
		...title.spPr,
		...textBodyStyle,
		...chartRunStyle(paragraph?.defaultProperties ?? {}),
		...chartRunStyle(paragraph?.runs[0] ?? {}),
		...(body ? { textBody: body, textBodyStyle } : {}),
	};
	const source = {
		...chart,
		formatting: {
			...chart.formatting,
			sourceXml: chart.formatting?.sourceXml ?? '',
			entries: { ...chart.formatting?.entries, axisTitle: entry },
		},
	};
	const appearance = chartAppearance(source, theme)?.axisTitle;
	const rich = chartTitleText(source, theme, 'axisTitle', title.text);
	return {
		title: title.text,
		...(rich ? { titleText: rich } : {}),
		...(appearance ? { appearance: { axisTitle: appearance } } : {}),
	};
}
