import { optionText, type OptionsContext } from './options-categories';
import type { OfficeOptionCategory, OfficeOptionControl } from './options-dialog';

const RULE_LABELS = {
	commonTypos: 'Correct common English typos',
	symbols: 'Replace text shortcuts with symbols',
	smartQuotes: 'Replace straight quotes with smart quotes',
	dashes: 'Replace hyphens with dashes',
	fractions: 'Replace fractions with fraction characters',
	autoLists: 'Start bulleted and numbered lists automatically',
};

export function proofingCategory(
	context: OptionsContext,
	settings: Readonly<Partial<Record<keyof typeof RULE_LABELS, boolean>>>,
	spelling: { key: string; info: string },
): OfficeOptionCategory {
	const { t } = context;
	const controls: OfficeOptionControl[] = Object.entries(RULE_LABELS)
		.filter(([key]) => Object.hasOwn(settings, key))
		.map(([key, label]) => ({ kind: 'toggle', key, label: t(label) }));
	return {
		id: 'proofing',
		label: t('Proofing'),
		description: optionText(context, 'Change how {product} corrects and formats your text.'),
		sections: [
			{
				id: 'autocorrect',
				title: t('AutoCorrect'),
				controls,
			},
			{
				id: 'spelling',
				title: t('Spelling'),
				controls: [
					{
						kind: 'toggle',
						key: spelling.key,
						label: t('Check spelling as you type'),
						info: t(spelling.info),
					},
				],
			},
		],
	};
}
