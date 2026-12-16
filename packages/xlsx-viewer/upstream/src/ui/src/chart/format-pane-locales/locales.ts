/**
 * The chart Format pane's display locales and the key prefix helper, apart from the caption
 * tables so the pane can name its languages without bundling them (`format-pane-strings.ts`).
 *
 * @module chart/format-pane-locales/locales
 */
export const CHART_FORMAT_LOCALES = ['en', 'fr', 'de', 'es', 'zh-CN', 'ja', 'ko'] as const;
export type ChartFormatLocale = (typeof CHART_FORMAT_LOCALES)[number];

/** `strings` with every key prefixed (PowerPoint's dictionary keeps them as `pptx.chartFormat.*`). */
export function prefixChartFormatStrings(
	strings: Readonly<Record<string, string>>,
	prefix: string,
): Record<string, string> {
	return Object.fromEntries(Object.entries(strings).map(([key, text]) => [prefix + key, text]));
}
