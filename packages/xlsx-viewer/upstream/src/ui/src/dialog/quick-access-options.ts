import type { QuickAccessPreferences } from '../chrome/quick-access';
import type { OfficeOptionCategory } from './options-dialog';

export function quickAccessCategory(
	t: (text: string) => string,
	preferences: QuickAccessPreferences,
): OfficeOptionCategory {
	return {
		id: 'qat',
		label: t('Quick Access Toolbar'),
		description: t('Customize the Quick Access Toolbar.'),
		sections: [
			{
				id: 'appearance',
				title: t('Toolbar appearance'),
				controls: [
					{ kind: 'toggle', key: 'qatVisible', label: t('Show Quick Access Toolbar') },
					{
						kind: 'select',
						key: 'qatPosition',
						label: t('Toolbar position'),
						choices: [
							{ value: 'above', label: t('Above the Ribbon') },
							{ value: 'below', label: t('Below the Ribbon') },
						],
					},
					{ kind: 'toggle', key: 'qatShowLabels', label: t('Show command labels') },
				],
			},
			{
				id: 'commands',
				title: t('Toolbar commands'),
				controls: [
					{
						kind: 'ordered-list',
						key: 'qatCommands',
						label: t('Commands on the toolbar'),
						choices: preferences
							.commands()
							.map(({ id, label }) => ({ value: id, label: t(label) })),
						addLabel: t('Add'),
						availableLabel: t('Available commands'),
						removeLabel: t('Remove {command}'),
						moveUpLabel: t('Move {command} up'),
						moveDownLabel: t('Move {command} down'),
						emptyLabel: t('No commands on the toolbar.'),
					},
				],
			},
		],
	};
}
