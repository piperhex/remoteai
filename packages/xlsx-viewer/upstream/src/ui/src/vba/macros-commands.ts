/**
 * The Macros dialog's list of macros and its command column: Run, Step Into, Edit, Create, Delete,
 * Options... and Cancel. A command that is unavailable with a reason stays focusable
 * (`aria-disabled`) and announces the reason; one without a reason is simply disabled.
 *
 * @module vba/macros-commands
 */
import { html, nothing, type TemplateResult } from 'lit';
import { macroLabel, type VbaCommandState, type VbaMacrosCommands } from './macros-model';
import type { VbaTranslate } from './strings/index';
import type { VbaMacroEntry } from './types';

export type MacrosCommand =
	| 'run'
	| 'stepInto'
	| 'edit'
	| 'create'
	| 'delete'
	| 'options'
	| 'cancel';

function button(
	label: string,
	id: string,
	state: VbaCommandState,
	press: () => void,
	className = '',
): TemplateResult {
	const reason = state.reason ? `${id}-reason` : undefined;
	return html`<button
			type="button"
			class=${className || nothing}
			data-command=${id}
			?disabled=${!state.enabled && !reason}
			aria-disabled=${!state.enabled && reason ? 'true' : nothing}
			aria-describedby=${reason ?? nothing}
			title=${state.reason ?? nothing}
			@click=${press}
			>${label}</button
		>${reason ? html`<span id=${reason} class="sr-only">${state.reason}</span>` : nothing}`;
}

/** The command buttons; `press` gets the command whose button was pressed while enabled. */
export function renderMacrosCommands(
	commands: VbaMacrosCommands,
	withOptions: boolean,
	t: VbaTranslate,
	press: (command: MacrosCommand) => void,
): TemplateResult {
	const act = (command: MacrosCommand, state: VbaCommandState) => () => {
		if (state.enabled) press(command);
	};
	return html`<div class="commands"
		>${button(t('run'), 'run', commands.run, act('run', commands.run))}${button(
			t('stepInto'),
			'step-into',
			commands.stepInto,
			act('stepInto', commands.stepInto),
		)}${button(t('edit'), 'edit', commands.edit, act('edit', commands.edit))}${button(
			t('create'),
			'create',
			commands.create,
			act('create', commands.create),
		)}${button(t('delete'), 'delete', commands.delete, act('delete', commands.delete))}${
			withOptions
				? button(t('options'), 'options', commands.options, act('options', commands.options))
				: nothing
		}${button(t('cancel'), 'cancel', { enabled: true }, () => press('cancel'), 'cancel')}</div
	>`;
}

/**
 * The listbox's options: the macro the name box names is selected (else the active row, the
 * first match while typing). A click picks a macro; a double click runs it.
 */
export function renderMacroList(
	shown: readonly VbaMacroEntry[],
	all: readonly VbaMacroEntry[],
	match: VbaMacroEntry | null,
	active: number,
	t: VbaTranslate,
	on: { pick(macro: VbaMacroEntry, index: number): void; run(): void },
): TemplateResult {
	if (!shown.length) return html`<p class="empty">${t('noMacros')}</p>`;
	return html`${shown.map(
		(macro, index) =>
			html`<div
				id=${`macro-${index}`}
				role="option"
				class="option"
				aria-selected=${macro === match || (!match && index === active) ? 'true' : 'false'}
				?data-active=${index === active}
				@click=${() => on.pick(macro, index)}
				@dblclick=${() => {
					on.pick(macro, index);
					on.run();
				}}
				>${macroLabel(macro, all)}</div
			>`,
	)}`;
}
