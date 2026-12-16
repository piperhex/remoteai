import type { OfficeOptionCategory, OfficeOptionControl } from '../dialog/options-dialog';

export const MAX_RECOVER_MINUTES = 120;
export const DEFAULT_RECOVERY_OPTIONS = { autoRecover: false, autoRecoverMinutes: 10 };

export function recoverMinutes(value: unknown, fallback: number): number {
	if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return fallback;
	const minutes = Math.round(Number(value));
	return Number.isFinite(minutes) ? Math.min(MAX_RECOVER_MINUTES, Math.max(1, minutes)) : fallback;
}

export function recoveryControls(t: (text: string) => string): OfficeOptionControl[] {
	return [
		{ kind: 'toggle', key: 'autoRecover', label: t('Save AutoRecover information') },
		{
			kind: 'number',
			key: 'autoRecoverMinutes',
			label: t('Minutes between AutoRecover saves'),
			min: 1,
			max: MAX_RECOVER_MINUTES,
			indent: true,
			enabledBy: 'autoRecover',
		},
	];
}

export function recoveryCategory(t: (text: string) => string): OfficeOptionCategory {
	return {
		id: 'save',
		label: t('Save'),
		description: t('Customize how documents are saved.'),
		sections: [
			{
				id: 'autorecover',
				title: t('AutoRecover'),
				description: t(
					'Keep a recovery copy of unsaved changes on this device. Reopen the same file to restore it.',
				),
				controls: recoveryControls(t),
			},
		],
	};
}
