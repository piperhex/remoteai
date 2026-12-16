import { html, nothing } from 'lit';
import { live } from 'lit/directives/live.js';
import { styleMap } from 'lit/directives/style-map.js';
import type { VbaUserFormDesign, VbaUserFormControlDesign } from 'ooxml-core/vba';
import type { VbaUserFormState } from 'ooxml-core/vba/run';
import {
	OfficeElement,
	controlStyles,
	definer,
	modalActiveElement,
	modalFocusableElements,
} from '../controls';
import { vbaUiStrings } from './strings/index';
import css from './user-form.css?raw';

export type FormAction =
	| { kind: 'input'; name: string; value: string }
	| { kind: 'click'; name: string }
	| { kind: 'hide' };

/** A document's own form, with a fixed application heading above the supplied
 * caption. The macro can change text and visibility, never the dialog chrome. */
export class OfficeUiVbaUserForm extends OfficeElement {
	static override styles = controlStyles(css);
	static override properties = {
		design: { attribute: false },
		model: { attribute: false },
		locale: { type: String },
		action: { attribute: false },
	};
	declare design: VbaUserFormDesign | null;
	declare model: VbaUserFormState | null;
	declare locale: string;
	declare action: ((action: FormAction) => Promise<void>) | null;
	#prior: HTMLElement | null = null;
	readonly #edits = new Map<string, FormAction & { kind: 'input' }>();

	constructor() {
		super();
		this.design = null;
		this.model = null;
		this.locale = '';
		this.action = null;
	}

	override connectedCallback() {
		const focused = modalActiveElement(this.ownerDocument);
		this.#prior = focused instanceof HTMLElement ? focused : null;
		super.connectedCallback();
	}

	override disconnectedCallback() {
		this.#edits.clear();
		super.disconnectedCallback();
		if (this.#prior?.isConnected) this.#prior.focus();
		this.#prior = null;
	}

	protected override updated() {
		const dialog = this.renderRoot.querySelector('dialog');
		if (!dialog || dialog.open) return;
		if (this.model?.modal && dialog.showModal) dialog.showModal();
		else if (dialog.show) dialog.show();
		else dialog.open = true;
		const first = dialog.querySelector<HTMLElement>('.body :is(input,button):enabled');
		(first ?? dialog.querySelector('button'))?.focus();
	}

	#dismiss(event: Event) {
		event.preventDefault();
		event.stopPropagation();
		void this.action?.({ kind: 'hide' });
	}

	#onKey(event: KeyboardEvent) {
		// Keep the document's shortcuts out of text fields. A modeless
		// form deliberately lets Tab continue back to the document.
		event.stopPropagation();
		if (event.key === 'Escape' && !event.isComposing) this.#dismiss(event);
		if (event.key !== 'Tab' || !this.model?.modal) return;
		const stops = modalFocusableElements(event.currentTarget as HTMLElement);
		const active = modalActiveElement(this.ownerDocument);
		if (active === (event.shiftKey ? stops[0] : stops.at(-1))) {
			event.preventDefault();
			(event.shiftKey ? stops.at(-1) : stops[0])?.focus();
		}
	}

	async #input(name: string, event: Event) {
		const value = (event.currentTarget as HTMLInputElement).value;
		const action = { kind: 'input', name, value } as const;
		this.#edits.set(name, action);
		try {
			await this.action?.(action);
		} finally {
			// An earlier Change reply must not move the caret over later typing.
			if (this.#edits.get(name) === action) {
				this.#edits.delete(name);
				if (this.isConnected) this.requestUpdate();
			}
		}
	}

	#control(site: VbaUserFormControlDesign, item: VbaUserFormState['controls'][number]) {
		if (!item.visible) return nothing;
		const { name } = site;
		const disabled = !this.model?.enabled || !item.enabled;
		const bounds = styleMap({
			left: site.left + 'pt',
			top: site.top + 'pt',
			width: site.width + 'pt',
			height: site.height + 'pt',
		});
		const click = () => void this.action?.({ kind: 'click', name });
		switch (site.kind) {
			case 'Label':
				return html`<span class="label" style=${bounds} aria-disabled=${String(disabled)}
					>${item.caption}</span
				>`;
			case 'TextBox':
				return html`<input
					type="text"
					aria-label=${name}
					style=${bounds}
					?disabled=${disabled}
					maxlength="32767"
					autocomplete="off"
					spellcheck="false"
					.value=${live(this.#edits.get(name)?.value ?? String(item.value))}
					@input=${(event: Event) => void this.#input(name, event)}
				/>`;
			case 'CommandButton':
				return html`<button
					type="button"
					style=${bounds}
					?disabled=${disabled}
					aria-label=${item.caption || name}
					@click=${click}
					>${item.caption}</button
				>`;
			case 'CheckBox':
				return html`<label style=${bounds}
					><input
						type="checkbox"
						aria-label=${item.caption || name}
						?disabled=${disabled}
						.checked=${live(item.value === true)}
						@change=${click}
					/>${item.caption}</label
				>`;
		}
	}

	protected override render() {
		const { design, model } = this;
		if (!design || !model?.visible) return nothing;
		const strings = vbaUiStrings(this.locale);
		const sites = design.controls.map((site, index) => ({ site, index }));
		sites.sort((a, b) => (a.site.tabIndex ?? 32768) - (b.site.tabIndex ?? 32768));
		return html`<dialog
			aria-labelledby="kind caption"
			aria-modal=${String(model.modal)}
			@cancel=${this.#dismiss}
			@keydown=${this.#onKey}
		>
			<header>
				<div>
					<span id="kind">VBA · ${strings.kindForm}</span>
					<h2 id="caption"><bdi>${model.caption || model.name}</bdi></h2>
				</div>
				<button
					type="button"
					class="close"
					aria-label=${strings.close}
					title=${strings.close}
					@click=${this.#dismiss}
					>×</button
				>
			</header>
			<div class="viewport">
				<div
					class="body"
					style=${styleMap({ width: design.width + 'pt', height: design.height + 'pt' })}
				>
					${sites.map(({ site, index }) => this.#control(site, model.controls[index]!))}
				</div>
			</div>
		</dialog>`;
	}
}

export const defineVbaUserForm = definer('office-ui-vba-user-form', () => OfficeUiVbaUserForm);
