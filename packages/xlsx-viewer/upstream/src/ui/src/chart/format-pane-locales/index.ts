/**
 * The shared chart Format pane's own translations: every `chartFormat.*` caption in each display
 * locale the products ship (English, French, German, Spanish, Simplified Chinese, Japanese,
 * Korean). Pure data with no imports, so a product dictionary can build on it
 * (`ooxml-ui/chart-format-locales`). The pane itself loads only the language it shows
 * (`format-pane-strings.ts`).
 *
 * @module chart/format-pane-locales
 */
import { chartFormatDe } from './de';
import { chartFormatEn } from './en';
import { chartFormatEs } from './es';
import { chartFormatFr } from './fr';
import { chartFormatJa } from './ja';
import { chartFormatKo } from './ko';
import type { ChartFormatLocale } from './locales';
import { chartFormatZhCN } from './zh-CN';

export { CHART_FORMAT_LOCALES, prefixChartFormatStrings, type ChartFormatLocale } from './locales';

/** `chartFormat.*` key -> caption, per locale. */
export const CHART_FORMAT_STRINGS: Readonly<
	Record<ChartFormatLocale, Readonly<Record<string, string>>>
> = {
	en: chartFormatEn,
	fr: chartFormatFr,
	de: chartFormatDe,
	es: chartFormatEs,
	'zh-CN': chartFormatZhCN,
	ja: chartFormatJa,
	ko: chartFormatKo,
};
