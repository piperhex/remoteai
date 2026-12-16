/** SpreadsheetML values in BIFF12 PhRun flag order. */
export const PHONETIC_TYPES = [
	'halfwidthKatakana',
	'fullwidthKatakana',
	'Hiragana',
	'noConversion',
] as const;
export const PHONETIC_ALIGNMENTS = ['noControl', 'left', 'center', 'distributed'] as const;
