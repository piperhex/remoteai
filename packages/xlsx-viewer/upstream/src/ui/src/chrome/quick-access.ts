import type { OfficeUiTitleBar } from './title-bar';
import type { OfficeTitleBarState } from './title-bar-types';
import type { OfficeOptionValues } from '../dialog/options-controls';

const QUICK_ACCESS_COMMANDS = [
	{ id: 'save', label: 'Save', icon: 'save', kind: 'file' },
	{ id: 'undo', label: 'Undo', icon: 'undo', kind: 'history' },
	{ id: 'redo', label: 'Redo', icon: 'redo', kind: 'history' },
	{ id: 'new', label: 'New', icon: 'plus', kind: 'file' },
	{ id: 'open', label: 'Open', icon: 'folder', kind: 'file' },
	{ id: 'print', label: 'Print', icon: 'print', kind: 'file' },
] as const;

type QuickAccessCommand = (typeof QUICK_ACCESS_COMMANDS)[number];

export const QUICK_ACCESS_DEFAULTS = {
	qatVisible: true,
	qatPosition: 'above',
	qatShowLabels: false,
	qatCommands: 'save,undo,redo',
};

function normalize(value: unknown) {
	if (!value || typeof value !== 'object') return QUICK_ACCESS_DEFAULTS;
	return {
		qatVisible: !('qatVisible' in value) || value.qatVisible !== false,
		qatPosition: 'qatPosition' in value && value.qatPosition === 'below' ? 'below' : 'above',
		qatShowLabels: 'qatShowLabels' in value && value.qatShowLabels === true,
		qatCommands:
			'qatCommands' in value && typeof value.qatCommands === 'string'
				? [...new Set(value.qatCommands.split(','))]
						.filter((id) => QUICK_ACCESS_COMMANDS.some((command) => command.id === id))
						.join(',')
				: QUICK_ACCESS_DEFAULTS.qatCommands,
	};
}

export function createQuickAccessPreferences(
	doc: Document,
	product: 'docx' | 'xlsx',
	isHidden: (command: QuickAccessCommand) => boolean,
) {
	const key = `ooxml.${product}.quickAccessToolbar`;
	const read = () => {
		try {
			return normalize(JSON.parse(doc.defaultView?.localStorage.getItem(key) ?? 'null'));
		} catch {
			return QUICK_ACCESS_DEFAULTS;
		}
	};
	let values = read();
	return {
		get values() {
			return values;
		},
		commands: () => QUICK_ACCESS_COMMANDS.filter((command) => !isHidden(command)),
		apply(draft: OfficeOptionValues, changed: readonly string[]): boolean {
			const edits = changed.filter((key) => Object.hasOwn(QUICK_ACCESS_DEFAULTS, key));
			if (!edits.length) return false;
			const patch = Object.fromEntries(edits.map((key) => [key, draft[key]]));
			values = normalize({ ...values, ...patch });
			try {
				doc.defaultView?.localStorage.setItem(
					key,
					JSON.stringify(normalize({ ...read(), ...patch })),
				);
			} catch {
				// The settings still apply to this editor when storage is unavailable.
			}
			return true;
		},
	};
}

export type QuickAccessPreferences = ReturnType<typeof createQuickAccessPreferences>;

/** The strip can sit in the document title bar or in its own row after the ribbon. */
export function createQuickAccessToolbar({
	titleBar,
	preferences,
	run,
}: {
	titleBar: OfficeUiTitleBar;
	preferences: QuickAccessPreferences;
	run(command: QuickAccessCommand): void;
}) {
	const container = titleBar.ownerDocument.createElement('div');
	container.dataset.quickAccessRow = '';
	container.hidden = true;
	const row = titleBar.ownerDocument.createElement('office-ui-title-bar') as OfficeUiTitleBar;
	row.setAttribute('placement', 'belowRibbon');
	row.setAttribute('mobile-quick-access', '');
	row.setAttribute('part', 'quick-access-toolbar');
	const activate = (event: Event) => {
		const id = (event as CustomEvent<{ command: string }>).detail.command;
		const command = preferences.commands().find((entry) => entry.id === id);
		if (command) run(command);
	};
	for (const bar of [titleBar, row]) bar.addEventListener('office-command', activate);
	return {
		row: container,
		render(
			t: (text: string) => string,
			stateFor: (command: QuickAccessCommand) => { disabled?: boolean; title?: string },
		): OfficeTitleBarState['quickAccess'] {
			const { qatVisible, qatCommands, qatPosition, qatShowLabels } = preferences.values;
			const commands = new Map<string, QuickAccessCommand>(
				preferences.commands().map((command) => [command.id, command]),
			);
			const items = qatVisible
				? qatCommands.split(',').flatMap((id) => {
						const command = commands.get(id);
						if (!command) return [];
						const label = t(command.label);
						return [{ id, icon: command.icon, label, title: label, ...stateFor(command) }];
					})
				: [];
			const quickAccess = { label: t('Quick access'), items, showLabels: qatShowLabels };
			const below = qatPosition === 'below' && items.length > 0;
			container.hidden = !below;
			if (below) {
				row.state = { fileName: '', quickAccess };
				if (!row.parentNode) container.append(row);
			} else row.remove();
			return qatPosition === 'above' ? quickAccess : undefined;
		},
	};
}
