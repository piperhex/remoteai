import type { OfficeOptionCategory, OfficeOptionValues, OptionsContext } from '../../controls';
import {
	CSV_DEFAULTS,
	CSV_OPTION_KEYS,
	readCsvPreferences,
	writeCsvPreferences,
} from '../csv-preferences';

const CONVERSION_LABELS = {
	leadingZeros: 'Remove leading zeros from numbers (00123)',
	longNumbers: 'Convert numbers with more than 15 digits',
	scientific: 'Convert scientific notation (123E5)',
	letterDates: 'Convert text such as JAN1 to dates',
	reportConversions: 'Report conversions that change imported values',
} satisfies Record<keyof typeof CSV_DEFAULTS, string>;

export function dataCategory({ t }: OptionsContext): OfficeOptionCategory {
	return {
		id: 'data',
		label: t('Data'),
		description: t('Choose how Excel reads text and CSV files.'),
		sections: [
			{
				id: 'csv-conversions',
				title: t('Automatic data conversion'),
				description: t('Turn off a conversion to keep matching values as text.'),
				controls: CSV_OPTION_KEYS.filter((key) => key !== 'reportConversions').map((key) => ({
					kind: 'toggle',
					key,
					label: t(CONVERSION_LABELS[key]),
				})),
			},
			{
				id: 'csv-warnings',
				title: t('Import warnings'),
				controls: [
					{
						kind: 'toggle',
						key: 'reportConversions',
						label: t(CONVERSION_LABELS.reportConversions),
					},
				],
			},
		],
	};
}

export function applyDataOptions(values: OfficeOptionValues, changed: readonly string[]): void {
	if (!changed.some((key) => Object.hasOwn(CSV_DEFAULTS, key))) return;
	const preferences = readCsvPreferences();
	for (const key of CSV_OPTION_KEYS) {
		const value = values[key];
		if (changed.includes(key) && typeof value === 'boolean') preferences[key] = value;
	}
	writeCsvPreferences(preferences);
}
