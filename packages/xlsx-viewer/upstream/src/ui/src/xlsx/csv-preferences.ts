import type { CsvConversions, CsvImportOptions } from 'ooxml-core/xlsx/load';
import { localPreference } from '../dialog/local-preference';

export const CSV_DEFAULTS = {
	leadingZeros: true,
	longNumbers: true,
	scientific: true,
	letterDates: true,
	reportConversions: true,
} satisfies Required<CsvConversions> & Required<Pick<CsvImportOptions, 'reportConversions'>>;

type CsvPreferences = { [K in keyof typeof CSV_DEFAULTS]: boolean };
export const CSV_OPTION_KEYS = Object.keys(CSV_DEFAULTS).filter(
	(key): key is keyof CsvPreferences => Object.hasOwn(CSV_DEFAULTS, key),
);

const preference = localPreference('ooxml.xlsx.csvImport', (value): CsvPreferences => {
	const options: CsvPreferences = { ...CSV_DEFAULTS };
	if (value && typeof value === 'object') {
		for (const [key, stored] of Object.entries(value)) {
			const option = CSV_OPTION_KEYS.find((candidate) => candidate === key);
			if (option && typeof stored === 'boolean') options[option] = stored;
		}
	}
	return options;
});

export const readCsvPreferences = preference.get;
export const writeCsvPreferences = preference.set;

/** The same preferences apply when opening a workbook and when importing a table. */
export function csvImportOptions(): CsvImportOptions {
	const { reportConversions, ...conversions } = readCsvPreferences();
	return { conversions, reportConversions };
}
