/**
 * The Macro Options dialog the Macros dialog opens: the macro's shortcut key (Ctrl+letter, with
 * Shift for an uppercase letter) and its description. A template over a draft the Macros dialog
 * holds, so it has no state of its own.
 *
 * @module vba/macro-options
 */
import { html, nothing } from 'lit';
import { live } from 'lit/directives/live.js';
import { isVbaShortcut } from './macros-model';
import type { VbaTranslate } from './strings/index';
import type { VbaMacroEntry } from './types';

export interface MacroOptionsDraft {
	macro: VbaMacroEntry;
	shortcut: string;
	description: string;
	/** The validation message shown under the shortcut field. */
	error: string;
}

export interface MacroOptionsActions {
	hasShortcuts?: boolean;
	change(draft: MacroOptionsDraft): void;
	save(draft: MacroOptionsDraft): void;
	cancel(): void;
}

/** "Ctrl+" or "Ctrl+Shift+" for the letter typed. */
export function shortcutPrefix(key: string, t: VbaTranslate): string {
	return key && key !== key.toLocaleLowerCase() ? t('shortcutCtrlShift') : t('shortcutCtrl');
}

/**
 * The dialog stays in the tree while closed (`draft` null), so closing it returns focus to the
 * Options button the way every `<office-ui-dialog>` does.
 */
export function renderMacroOptions(
	draft: MacroOptionsDraft | null,
	t: VbaTranslate,
	actions: MacroOptionsActions,
) {
	return html`<office-ui-dialog
		?open=${draft !== null}
		class="options-dialog"
		heading=${t('optionsTitle')}
		close-label=${t('close')}
		@office-dialog-close=${(event: Event) => {
			if (event.target !== event.currentTarget) return;
			event.preventDefault();
			actions.cancel();
		}}
		>${draft ? optionsBody(draft, t, actions) : nothing}</office-ui-dialog
	>`;
}

function optionsBody(draft: MacroOptionsDraft, t: VbaTranslate, actions: MacroOptionsActions) {
	const submit = () => {
		if (!isVbaShortcut(draft.shortcut))
			return actions.change({ ...draft, error: t('invalidShortcut') });
		actions.save(draft);
	};
	return html`<div class="options"
			><p class="options-macro">${t('optionsMacro', { name: draft.macro.name })}</p>${
				actions.hasShortcuts === false
					? nothing
					: html`<label for="shortcut">${t('shortcutKey')}</label
							><div class="shortcut"
								><span id="shortcut-prefix">${shortcutPrefix(draft.shortcut, t)}</span
								><input
									id="shortcut"
									type="text"
									maxlength="1"
									autocomplete="off"
									spellcheck="false"
									aria-describedby=${draft.error ? 'shortcut-prefix shortcut-hint shortcut-error' : 'shortcut-prefix shortcut-hint'}
									aria-invalid=${draft.error ? 'true' : 'false'}
									.value=${live(draft.shortcut)}
									@input=${(event: Event) =>
										actions.change({
											...draft,
											shortcut: (event.target as HTMLInputElement).value,
											error: '',
										})}
									@keydown=${(event: KeyboardEvent) => {
										if (event.key === 'Enter' && !event.isComposing) {
											event.preventDefault();
											submit();
										}
									}} /></div
							><p id="shortcut-hint" class="hint">${t('shortcutHint')}</p>${
								draft.error
									? html`<p id="shortcut-error" class="error" role="alert">${draft.error}</p>`
									: nothing
							}`
			}<label for="options-description">${t('description')}</label
			><input
				id="options-description"
				type="text"
				@keydown=${(event: KeyboardEvent) => {
					if (event.key === 'Enter' && !event.isComposing) {
						event.preventDefault();
						submit();
					}
				}}
				.value=${live(draft.description)}
				@input=${(event: Event) =>
					actions.change({
						...draft,
						description: (event.target as HTMLInputElement).value,
					})} /></div
		><button slot="footer" type="button" class="primary" data-command="options-ok" @click=${submit}
			>${t('ok')}</button
		><button
			slot="footer"
			type="button"
			data-command="options-cancel"
			@click=${() => actions.cancel()}
			>${t('cancel')}</button
		>`;
}
