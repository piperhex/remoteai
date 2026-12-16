import { html, nothing, type PropertyValues } from 'lit';
import { live } from 'lit/directives/live.js';
import {
	OfficeElement,
	confirmDialog,
	controlStyles,
	defineDialog,
	definer,
	flag,
} from '../controls';
import { renderMacroList, renderMacrosCommands, type MacrosCommand } from './macros-commands';
import { renderMacroOptions, type MacroOptionsDraft } from './macro-options';
import css from './macros-dialog.css?raw';
import { filterMacros, macroLabel, macrosCommands, matchMacro, sortMacros } from './macros-model';
import { vbaTranslator, vbaUiStrings, type VbaTranslate, type VbaUiStrings } from './strings/index';
import type { VbaMacroEntry, VbaMacrosModel } from './types';

/** The Macros dialog's events; each detail is {@link VbaMacrosEventDetail}. */
export const VBA_MACROS_EVENTS = {
	run: 'office-vba-macro-run',
	stepInto: 'office-vba-macro-step-into',
	edit: 'office-vba-macro-edit',
	create: 'office-vba-macro-create',
	delete: 'office-vba-macro-delete',
	optionsChange: 'office-vba-macro-options-change',
	scopeChange: 'office-vba-macro-scope-change',
	close: 'office-vba-macros-close',
} as const;

export interface VbaMacrosEventDetail {
	/** The macro the name box names; null for `create` (a new name) and `scope-change`. */
	macro: VbaMacroEntry | null;
	/** The name box's text. */
	name: string;
	scope: string;
	/** `options-change` only: the new shortcut letter (`''` for none) and description. */
	shortcut?: string;
	description?: string;
}

const EMPTY: VbaMacrosModel = { macros: [], scopes: [], canRun: false, canEdit: false };

/**
 * `<office-ui-vba-macros-dialog>`: the Macros dialog (Alt+F8), on `<office-ui-dialog>`. The list
 * is sorted by name, as Office lists it (a name two macros share shows qualified). Typing in the
 * Macro name box filters the list by prefix and selects the first match (a combobox: Up and Down
 * walk the list and put the macro's name in the box, Enter runs); "Macros in" picks the scope; the
 * description of the named macro shows below. Run, Edit, Create, Delete and Options... (shortcut
 * key and description) report what the user asked for; the host does it and updates `model`. Step
 * Into requires a host debugger and access to source. Every unavailable command with a
 * reason stays focusable and announces it. Delete asks first. Events: see
 * {@link VBA_MACROS_EVENTS}; any command closes the dialog except Delete and Options.
 */
export class OfficeUiVbaMacrosDialog extends OfficeElement {
	static override styles = controlStyles(css);
	static override properties = {
		open: flag,
		model: { attribute: false },
		locale: { type: String },
		strings: { attribute: false },
		typed: { state: true },
		query: { state: true },
		active: { state: true },
		picked: { state: true },
		draft: { state: true },
	};
	declare open: boolean;
	declare model: VbaMacrosModel;
	declare locale: string;
	declare strings: Partial<VbaUiStrings> | null;
	declare typed: string;
	/** What the user typed last: it filters the list (picking a macro leaves it alone). */
	declare query: string;
	declare active: number;
	/** The entry chosen in the list: it stays the named macro while the box shows its name. */
	declare picked: VbaMacroEntry | null;
	declare draft: MacroOptionsDraft | null;
	/** The first Down after typing takes the selected first match rather than the one after it. */
	private soft = false;

	constructor() {
		super();
		this.open = false;
		this.model = EMPTY;
		this.locale = '';
		this.strings = null;
		this.typed = '';
		this.query = '';
		this.active = -1;
		this.picked = null;
		this.draft = null;
	}

	private get t(): VbaTranslate {
		return vbaTranslator(vbaUiStrings(this.locale, this.strings));
	}

	private get scope(): string {
		return this.model.scope ?? this.model.scopes[0]?.id ?? '';
	}

	private get sorted(): VbaMacroEntry[] {
		return sortMacros(this.model.macros);
	}

	private get named(): VbaMacroEntry | null {
		return matchMacro(this.model.macros, this.typed, this.picked);
	}

	private detail(macro: VbaMacroEntry | null): VbaMacrosEventDetail {
		return { macro, name: this.typed.trim(), scope: this.scope };
	}

	protected override willUpdate(changed: PropertyValues<this>): void {
		const opened = changed.has('open') && this.open;
		if (opened || (changed.has('model') && !this.typed)) {
			const first = this.model.selected ?? this.sorted[0]?.name ?? '';
			this.picked = matchMacro(this.model.macros, first);
			this.typed = this.picked ? macroLabel(this.picked, this.model.macros) : first;
			this.query = '';
			this.active = -1;
			this.draft = null;
		}
		if (changed.has('model') && this.picked && !this.model.macros.includes(this.picked))
			this.picked = null;
	}

	/** Focus the first field when the dialog or its Options dialog opens; keep the pick in view. */
	protected override updated(changed: PropertyValues<this>): void {
		const field =
			changed.has('draft') && this.draft && !changed.get('draft')
				? this.model.hasShortcuts === false
					? '#options-description'
					: '#shortcut'
				: changed.has('open') && this.open
					? '#name'
					: '';
		if (field) this.renderRoot.querySelector<HTMLElement>(field)?.focus();
		if (changed.has('active') || changed.has('open'))
			this.renderRoot
				.querySelector<HTMLElement>(
					this.active >= 0 ? `#macro-${this.active}` : '.option[aria-selected="true"]',
				)
				?.scrollIntoView?.({ block: 'nearest' });
	}

	/** Restore the dialog's initial focus after its trust bar closes. */
	focusName(): void {
		this.renderRoot.querySelector<HTMLElement>('#name')?.focus();
	}

	private close(): void {
		this.open = false;
		this.draft = null;
		this.fire(VBA_MACROS_EVENTS.close, this.detail(null));
	}

	private async command(name: MacrosCommand): Promise<void> {
		const macro = this.named;
		if (name === 'cancel') return this.close();
		if (name === 'options') {
			if (macro)
				this.draft = {
					macro,
					shortcut: macro.shortcut ?? '',
					description: macro.description ?? '',
					error: '',
				};
			return;
		}
		if (name === 'delete') {
			if (!macro) return;
			const sure = await confirmDialog({
				title: this.t('deleteTitle'),
				message: this.t('deleteMessage', { name: macroLabel(macro, this.model.macros) }),
				confirmLabel: this.t('yes'),
				cancelLabel: this.t('no'),
				tone: 'danger',
				host: this.renderRoot.querySelector('office-ui-dialog'),
			});
			if (sure) this.fire(VBA_MACROS_EVENTS.delete, this.detail(macro));
			return;
		}
		this.fire(VBA_MACROS_EVENTS[name], this.detail(name === 'create' ? null : macro));
		this.open = false;
	}

	private pick(macro: VbaMacroEntry, index: number): void {
		this.picked = macro;
		this.typed = macroLabel(macro, this.model.macros);
		this.active = index;
		this.soft = false;
	}

	private onInput(value: string, shown: (typed: string) => readonly VbaMacroEntry[]): void {
		this.typed = value;
		this.query = value;
		this.picked = null;
		// Typing selects the first match, as Office does; Down then takes it.
		this.active = value.trim() && shown(value).length ? 0 : -1;
		this.soft = this.active === 0;
	}

	private onNameKey(event: KeyboardEvent, shown: readonly VbaMacroEntry[]): void {
		if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
			event.preventDefault();
			if (!shown.length) return;
			const step = event.key === 'ArrowDown' ? (this.soft ? 0 : 1) : -1;
			const next = Math.min(shown.length - 1, Math.max(0, this.active + step));
			this.pick(shown[next]!, next);
		} else if (event.key === 'Enter' && !event.isComposing) {
			event.preventDefault();
			if (macrosCommands(this.model, this.typed, this.t, this.picked).run.enabled)
				void this.command('run');
		}
	}

	private saveOptions(draft: MacroOptionsDraft): void {
		if (
			draft.shortcut &&
			draft.shortcut !== draft.macro.shortcut &&
			this.model.macros.some((entry) => entry.shortcut === draft.shortcut)
		) {
			this.draft = { ...draft, error: this.t('shortcutInUse') };
			return;
		}
		this.draft = null;
		this.fire(VBA_MACROS_EVENTS.optionsChange, {
			...this.detail(draft.macro),
			shortcut: draft.shortcut,
			description: draft.description,
		});
	}

	protected override render() {
		const t = this.t;
		const model = this.model;
		const sorted = this.sorted;
		const shown = filterMacros(sorted, this.query);
		const match = this.named;
		const commands = macrosCommands(model, this.typed, t, this.picked);
		const activeId = this.active >= 0 && this.active < shown.length ? `macro-${this.active}` : '';
		const notice = !model.canRun ? (model.disabledReason ?? t('macrosDisabled')) : '';
		return html`<office-ui-dialog
				?open=${this.open}
				heading=${t('macrosTitle')}
				close-label=${t('close')}
				@office-dialog-close=${(event: Event) => {
					if (event.target !== event.currentTarget) return;
					event.preventDefault();
					this.close();
				}}
				><div class="layout"
					><div class="main"
						><label for="name">${t('macroName')}</label
						><input
							id="name"
							type="text"
							role="combobox"
							autocomplete="off"
							spellcheck="false"
							aria-autocomplete="list"
							aria-expanded="true"
							aria-controls="list"
							aria-activedescendant=${activeId || nothing}
							.value=${live(this.typed)}
							@input=${(event: Event) =>
								this.onInput((event.target as HTMLInputElement).value, (typed) =>
									filterMacros(sorted, typed),
								)}
							@keydown=${(event: KeyboardEvent) => this.onNameKey(event, shown)}
						/><div id="list" class="list" role="listbox" aria-label=${t('macroList')}
							>${renderMacroList(shown, model.macros, match, this.active, t, {
								pick: (macro, index) => this.pick(macro, index),
								run: () => model.canRun && void this.command('run'),
							})}</div
						><label for="scope">${t('macrosIn')}</label
						><select
							id="scope"
							.value=${live(this.scope)}
							@change=${(event: Event) =>
								this.fire(VBA_MACROS_EVENTS.scopeChange, {
									...this.detail(null),
									scope: (event.target as HTMLSelectElement).value,
								})}
							>${model.scopes.map(
								(scope) =>
									html`<option value=${scope.id} ?selected=${scope.id === this.scope}
										>${scope.label}</option
									>`,
							)}</select
						><div class="description" role="group" aria-labelledby="description-label"
							><span id="description-label">${t('description')}</span
							><p>${match?.description || (match ? t('noDescription') : '')}</p></div
						><slot name="macro-trust"
							>${notice ? html`<p class="notice" role="note">${notice}</p>` : nothing}</slot
						></div
					>${renderMacrosCommands(commands, model.hasOptions !== false, t, (command) => void this.command(command))}</div
				></office-ui-dialog
			>${renderMacroOptions(this.draft, t, {
				hasShortcuts: model.hasShortcuts !== false,
				change: (draft) => (this.draft = draft),
				save: (draft) => this.saveOptions(draft),
				cancel: () => (this.draft = null),
			})}`;
	}
}

export const defineVbaMacrosDialog = definer(
	'office-ui-vba-macros-dialog',
	() => OfficeUiVbaMacrosDialog,
	[defineDialog],
);
