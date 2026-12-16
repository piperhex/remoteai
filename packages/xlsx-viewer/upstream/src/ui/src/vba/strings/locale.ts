import { normalizeLocale } from 'ooxml-core/i18n';

export const VBA_UI_LOCALES = ['en', 'fr', 'de', 'es', 'zh-CN', 'ja', 'ko'] as const;
export type VbaUiLocale = (typeof VBA_UI_LOCALES)[number];

/** The supported locale for a BCP 47 tag (`fr-CA` is `fr`, `zh-Hans` is `zh-CN`), else English. */
export function vbaUiLocale(locale: string | null | undefined): VbaUiLocale {
	if (/^zh(?:[-_]|$)/iu.test(locale ?? '')) return 'zh-CN';
	return normalizeLocale(locale, VBA_UI_LOCALES, 'en');
}
