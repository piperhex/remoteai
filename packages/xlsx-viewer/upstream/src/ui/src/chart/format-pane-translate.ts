/**
 * The chart Format pane's translator: a product's own captions (`translateLabel`) first, then the
 * pane's shared dictionary for the display locale, then English. Another language reads as English
 * until the translations have loaded (`requestChartFormatStrings`); the translator looks the
 * dictionary up on every call, so captions drawn after the load are translated.
 *
 * @module chart/format-pane-translate
 */
import { normalizeLocale } from 'ooxml-core/i18n';
import type { ChartFormatTranslate } from './format-pane-common';
import { chartFormatEn } from './format-pane-locales/en';
import { CHART_FORMAT_LOCALES, type ChartFormatLocale } from './format-pane-locales/locales';
import { chartFormatStrings } from './format-pane-strings';

/** A supported pane locale for any BCP 47 tag (`fr-CA` is French), English otherwise. */
export const chartFormatLocale = (value: string | null | undefined): ChartFormatLocale =>
	normalizeLocale(value, CHART_FORMAT_LOCALES, 'en');

/**
 * Translates `chartFormat.*` captions for `locale`. `override` (a product's translator) wins
 * where it knows the key, that is where it returns neither the key nor an empty string.
 */
export function chartFormatTranslator(
	locale: string | null | undefined,
	override?: ChartFormatTranslate,
): ChartFormatTranslate {
	const shown = chartFormatLocale(locale);
	return (key, params, fallback) => {
		const own = override?.(key, params, fallback);
		if (own && own !== key) return own;
		return chartFormatStrings(shown)[key] ?? chartFormatEn[key] ?? key;
	};
}
