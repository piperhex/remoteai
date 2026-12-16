/**
 * The chart Format pane's captions as the pane loads them: English is bundled, and the other
 * languages load when a pane is first shown in one of them, so a chart edited in English never
 * downloads the translations. They load as the one table `ooxml-ui/chart-format-locales` and
 * `ooxml-ui/controls` export (`CHART_FORMAT_STRINGS`); this package's own build, whose entries
 * carry that table anyway, uses `format-pane-strings-static.ts` instead (`tsup.config.ts`).
 *
 * @module chart/format-pane-strings
 */
import { chartFormatEn } from './format-pane-locales/en';
import type { ChartFormatLocale } from './format-pane-locales/locales';

type Table = Readonly<Record<ChartFormatLocale, Readonly<Record<string, string>>>>;

let table: Table | undefined;
let pending: Promise<void> | undefined;

/** The captions of `locale` once the translations have loaded; English until then. */
export const chartFormatStrings = (locale: ChartFormatLocale): Readonly<Record<string, string>> =>
	table?.[locale] ?? chartFormatEn;

/** Loads every translation, once. A failed load keeps English and is retried on the next call. */
export function loadChartFormatStrings(): Promise<void> {
	if (table) return Promise.resolve();
	return (pending ??= import('./format-pane-locales/index').then(
		(m) => {
			table = m.CHART_FORMAT_STRINGS;
		},
		(error: unknown) => {
			pending = undefined;
			throw error;
		},
	));
}

/**
 * Starts loading the translations when `locale` is not English and they have not loaded, and calls
 * `ready` once they have (a pane renders again).
 */
export function requestChartFormatStrings(locale: ChartFormatLocale, ready: () => void): void {
	if (!table && locale !== 'en') void loadChartFormatStrings().then(ready, () => undefined);
}
