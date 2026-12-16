/**
 * Excel-style title bar: the X badge and quick access toolbar (Save, Undo, Redo), the file name
 * and save state and "Tell me". The shared `office-ui-title-bar` draws them from translated
 * state; while the workbook is shared, the people in the session (the shared presence stack) sit
 * in its `collaboration` slot. The editing mode, Comments and Share live at the right end of the
 * ribbon tab row, as in Excel (ribbon-actions.ts).
 */
import { defineTitleBar } from '../controls';
import type { OfficeUiTitleBar } from '../chrome/title-bar';
import { createQuickAccessPreferences, createQuickAccessToolbar } from '../chrome/quick-access';
import type { FileCommand } from './events';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { historyOf, searchCommands, type TellMeHandlers } from 'ooxml-core/xlsx/ui';
import { definePresence, type PresenceParticipant } from '../presence';
import { participants } from './backstage/pages-share';
import type { XlsxCollaborationState } from './collaboration-types';

export type SaveState = 'saved' | 'dirty' | 'saving' | 'saved-local';

export interface TitleBarHandlers extends TellMeHandlers {
	fileCommand(command: FileCommand): void;
	/** Commands Tell me leaves out because their only ribbon tab is one the host removed. */
	searchHidden?(): ReadonlySet<string>;
	/** Sharing state for the presence stack; absent hides it. */
	collaboration?(): XlsxCollaborationState;
}

export interface TitleBar {
	readonly element: HTMLElement;
	readonly quickAccessRow: HTMLElement;
	setFileName(name: string): void;
	/** `detail` replaces the state's text while saving (the progress of an upload). */
	setSaveState(state: SaveState, detail?: string): void;
	/** Re-reads undo/redo and the people in a shared session. */
	refresh(): void;
	relocalize(): void;
	focusTellMe(): void;
}

const SAVE_STATE_TEXT: Record<SaveState, string> = {
	saved: 'Saved',
	dirty: 'Unsaved changes',
	saving: 'Saving...',
	'saved-local': 'Saved to this device',
};

export function createTitleBar(
	ctx: EditorContext,
	handlers: TitleBarHandlers,
	preferences = createQuickAccessPreferences(ctx.host.ownerDocument, 'xlsx', (command) =>
		handlers.isHidden(`${command.kind === 'file' ? 'file' : 'edit'}.${command.id}`),
	),
): TitleBar {
	defineTitleBar();
	const doc = ctx.host.ownerDocument;
	const element = doc.createElement('office-ui-title-bar') as OfficeUiTitleBar;
	element.className = 'xve-titlebar';
	element.setAttribute('mobile-quick-access', '');
	element.setAttribute('part', 'title-bar');
	const toolbar = createQuickAccessToolbar({
		titleBar: element,
		preferences,
		run(command) {
			if (command.kind === 'file') handlers.fileCommand(command.id);
			// Give focus back to the sheet so Ctrl+Z and Ctrl+Y go on working.
			else void ctx.commands.run(`edit.${command.id}`).then(() => ctx.grid()?.focus());
		},
	});

	definePresence();
	const people = doc.createElement('office-ui-presence') as HTMLElement & {
		participants: PresenceParticipant[];
	};
	people.className = 'xve-title-people';
	people.slot = 'collaboration';
	people.setAttribute('max', '3');
	people.hidden = true;
	element.append(people);

	let fileName = '';
	let saveState: SaveState = 'saved';
	let saveDetail: string | undefined;

	const render = () => {
		element.state = {
			appMark: 'X',
			fileName,
			status: saveDetail ?? ctx.t(SAVE_STATE_TEXT[saveState]),
			tone: saveState === 'saving' ? 'saving' : 'idle',
			quickAccess: toolbar.render(ctx.t, (command) => {
				if (command.kind === 'history') {
					const undoLabel = command.id === 'undo' ? historyOf(ctx)?.undoLabel() : undefined;
					const shortcut = command.id === 'undo' ? 'Ctrl+Z' : 'Ctrl+Y';
					return {
						title: `${ctx.t(command.label)}${undoLabel ? ` ${ctx.t(undoLabel)}` : ''} (${shortcut})`,
						disabled: !ctx.commands.isEnabled(`edit.${command.id}`),
					};
				}
				if (command.id === 'save') return { title: `${ctx.t('Save')} (Ctrl+S)` };
				return { disabled: command.id === 'print' && !ctx.workbook() };
			}),
			search: {
				placeholder: ctx.t('Tell me what you want to do'),
				label: ctx.t('Tell me what you want to do'),
				heading: ctx.t('Best matches'),
				empty: ctx.t('No matching commands'),
				match: (query) => {
					const tabOnly = handlers.searchHidden?.();
					const hidden = (id: string) => handlers.isHidden(id) || !!tabOnly?.has(id);
					return searchCommands(ctx, query, hidden).map((command) => ({
						id: command.id,
						label: ctx.t(command.label),
						...(command.shortcut ? { category: command.shortcut } : {}),
					}));
				},
			},
		};
	};

	// Escape in an empty Tell me box gives focus back to the sheet, as Excel does (a first Escape
	// with text in the box only clears it). Captured here, before the field clears itself.
	element.addEventListener(
		'keydown',
		(event) => {
			const field = element.searchField as HTMLInputElement | null;
			if (event.key !== 'Escape' || !field || !event.composedPath().includes(field)) return;
			if (field.value || element.state?.search?.collapsed) return;
			queueMicrotask(() => ctx.grid()?.focus());
		},
		true,
	);
	element.addEventListener('office-command-search', (event) => {
		const { command: id } = (event as CustomEvent<{ query: string; command?: string }>).detail;
		const command = id ? ctx.commands.get(id) : undefined;
		if (!command) return;
		// A command that needs a value takes the user to its ribbon control.
		if (command.value && handlers.revealControl(command.id)) return;
		ctx.grid()?.focus();
		void ctx.commands.run(command.id);
	});

	const relocalize = () => {
		people.setAttribute('label', ctx.t('People in this session'));
		render();
	};
	const refresh = () => {
		const sharing = handlers.collaboration?.();
		people.hidden = !sharing?.active;
		const next = sharing?.active ? participants(sharing) : [];
		if (JSON.stringify(next) !== JSON.stringify(people.participants)) people.participants = next;
		render();
	};
	relocalize();
	return {
		element,
		quickAccessRow: toolbar.row,
		setFileName(value) {
			fileName = value;
			render();
		},
		setSaveState(value, detail) {
			saveState = value;
			saveDetail = value === 'saving' ? detail : undefined;
			render();
		},
		refresh,
		relocalize,
		focusTellMe: () => element.searchField?.focus(),
	};
}
