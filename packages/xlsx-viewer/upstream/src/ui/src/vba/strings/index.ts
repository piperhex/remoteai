/**
 * The shared VBA elements' own translations, in every display locale the products ship (English,
 * French, German, Spanish, Simplified Chinese, Japanese, Korean). The elements take a `locale`
 * and an optional `strings` override, so a product needs no dictionary entries of its own.
 *
 * @module vba/strings
 */
import { vbaUiLocale, type VbaUiLocale } from './locale';
import { vbaStringsDe } from './de';
import { vbaStringsEn, type VbaUiStringKey, type VbaUiStrings } from './en';
import { vbaStringsEs } from './es';
import { vbaStringsFr } from './fr';
import { vbaStringsJa } from './ja';
import { vbaStringsKo } from './ko';
import { vbaStringsZhCN } from './zh-CN';

export { VBA_UI_LOCALES, vbaUiLocale, type VbaUiLocale } from './locale';
export type { VbaUiStringKey, VbaUiStrings } from './en';

export const VBA_UI_STRINGS: Readonly<Record<VbaUiLocale, VbaUiStrings>> = {
	en: vbaStringsEn,
	fr: vbaStringsFr,
	de: vbaStringsDe,
	es: vbaStringsEs,
	'zh-CN': vbaStringsZhCN,
	ja: vbaStringsJa,
	ko: vbaStringsKo,
};

/** The captions for `locale`, with a product's own `overrides` on top. */
export function vbaUiStrings(
	locale: string | null | undefined,
	overrides?: Partial<VbaUiStrings> | null,
): VbaUiStrings {
	const table = VBA_UI_STRINGS[vbaUiLocale(locale)];
	return overrides ? { ...table, ...overrides } : table;
}

/** Fill `{name}` placeholders; an unknown placeholder stays as written. */
export function formatVbaString(
	template: string,
	values: Readonly<Record<string, string | number>>,
): string {
	return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
		name in values ? String(values[name]) : whole,
	);
}

/** A translator over one locale: `t('run')`, `t('deleteMessage', { name })`. */
export type VbaTranslate = (
	key: VbaUiStringKey,
	values?: Readonly<Record<string, string | number>>,
) => string;

export function vbaTranslator(strings: VbaUiStrings): VbaTranslate {
	return (key, values) => (values ? formatVbaString(strings[key], values) : strings[key]);
}
