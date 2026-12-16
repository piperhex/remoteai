import type { OfficeOptionSection } from '../controls';
import { macroSecurityCopy } from './strings/security';

export function macroSettingsSection(locale: string, disabled: boolean): OfficeOptionSection {
	const strings = macroSecurityCopy(locale);
	return {
		id: 'macro-settings',
		title: strings.securityTitle,
		description: disabled ? strings.securityOff : strings.securityOn,
		controls: [],
	};
}
