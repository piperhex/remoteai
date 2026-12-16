/**
 * Display strings of the File > Options dialog that every product shares (category names, the
 * dialog's buttons, the common sections and the reasons a setting is not available). Keys are the
 * English text, so a product merges them into its own dictionary. `{product}` is replaced with
 * the product name (Word, Excel, Visio) by the options builders in `ooxml-ui`.
 */
import { enOptionStrings, type OptionStrings } from './option-strings-en';
import {
	deOptionStrings,
	esOptionStrings,
	frOptionStrings,
	zhOptionStrings,
} from './option-strings-locales';

export { enOptionStrings, type OptionStrings } from './option-strings-en';

/** The shared options strings of one display locale (`en`, `fr`, `de`, `es`, `zh-CN`). */
export const optionStrings = {
	en: enOptionStrings,
	fr: frOptionStrings,
	de: deOptionStrings,
	es: esOptionStrings,
	'zh-CN': zhOptionStrings,
} as const satisfies Record<string, OptionStrings>;
