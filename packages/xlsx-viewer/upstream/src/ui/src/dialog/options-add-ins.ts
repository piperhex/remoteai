import type { OfficeServiceText } from './office-service-dialog';
import type { OfficeOptionCategory, OfficeOptionSection } from './options-dialog';
import { normalizeLocale } from 'ooxml-core/i18n';

const ADD_IN_OPTIONS_COPY = {
	en: ['Office Add-ins', 'View and manage Microsoft Office Add-ins.', 'Manage Add-ins'],
	fr: [
		'Compléments Office',
		'Affichez et gérez les compléments Microsoft Office.',
		'Gérer les compléments',
	],
	de: ['Office-Add-Ins', 'Microsoft Office-Add-Ins anzeigen und verwalten.', 'Add-Ins verwalten'],
	es: [
		'Complementos de Office',
		'Vea y administre los complementos de Microsoft Office.',
		'Administrar complementos',
	],
	'zh-CN': ['Office 加载项', '查看和管理 Microsoft Office 加载项。', '管理加载项'],
	ja: ['Office アドイン', 'Microsoft Office アドインを表示および管理します。', 'アドインの管理'],
	ko: ['Office 추가 기능', 'Microsoft Office 추가 기능을 보고 관리합니다.', '추가 기능 관리'],
} as const;

const LOCALES = ['en', 'fr', 'de', 'es', 'zh-CN', 'ja', 'ko'] as const;

export function addInOptionsSection(locale: string, open?: () => void): OfficeOptionSection {
	const [title, description, label] = ADD_IN_OPTIONS_COPY[normalizeLocale(locale, LOCALES, 'en')];
	return {
		id: 'office-add-ins',
		title,
		description,
		controls: [],
		...(open ? { action: { label, run: open } } : {}),
	};
}

export function addInOptionsCategory(
	locale: string,
	t: OfficeServiceText,
	open?: () => void,
): OfficeOptionCategory {
	return {
		id: 'add-ins',
		label: t('Add-ins'),
		sections: [addInOptionsSection(locale, open)],
	};
}
