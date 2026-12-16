import { html, nothing, type PropertyValues } from 'lit';
import {
	OfficeElement,
	controlStyles,
	defineMessageBar,
	definer,
	type OfficeMessageBarState,
} from '../controls';
import { vbaTranslator, vbaUiStrings, type VbaTranslate, type VbaUiStrings } from './strings/index';
import css from './trust-bar.css?raw';
import type { VbaTrustModel } from './types';

/** The trust bar's events, by what the user did. */
export const VBA_TRUST_EVENTS = {
	enable: 'office-vba-trust-enable',
	dismiss: 'office-vba-trust-dismiss',
	details: 'office-vba-trust-details',
} as const;

/** The message bar state for a trust model: who may enable, and the wording. */
export function vbaTrustBarState(model: VbaTrustModel, t: VbaTranslate): OfficeMessageBarState {
	const close = t('dismissMacroWarning');
	switch (model.kind) {
		case 'signed-untrusted':
			return {
				kind: 'security',
				title: t('securityWarning'),
				message:
					model.message ??
					(model.publisher
						? t('trustSigned', { publisher: model.publisher })
						: t('trustSignedUnknown')),
				actionLabel: t('enableContent'),
				closeLabel: close,
			};
		case 'suspicious':
			return {
				kind: 'risk',
				title: t('securityRisk'),
				message: model.message ?? t('trustSuspicious'),
				closeLabel: close,
			};
		case 'internet':
			return {
				kind: 'risk',
				title: t('securityRisk'),
				message: model.message ?? t('trustInternet'),
				closeLabel: close,
			};
		default:
			return {
				kind: 'security',
				title: t('securityWarning'),
				message: model.message ?? t('trustDisabled'),
				actionLabel: t('enableContent'),
				closeLabel: close,
			};
	}
}

/**
 * `<office-ui-vba-trust-bar>`: the message bar a document with macros opens under, built on
 * `<office-ui-message-bar>`. `model` ({@link VbaTrustModel}) picks the variant: macros disabled
 * and a signed project from an untrusted publisher offer Enable Content; a suspicious project and
 * a file from an untrusted source never do (the red bar). Details opens a panel that lists what
 * would run on its own once content is enabled (`model.autoExec`); Escape closes it. Events:
 * `office-vba-trust-enable`, `office-vba-trust-dismiss` (the close button) and
 * `office-vba-trust-details` `{ open }`. The host decides what enabling does and when the bar
 * goes away. Captions come from `locale` (and a `strings` override).
 */
export class OfficeUiVbaTrustBar extends OfficeElement {
	static override styles = controlStyles(css);
	static override properties = {
		model: { attribute: false },
		locale: { type: String },
		strings: { attribute: false },
		detailsOpen: { attribute: false },
	};
	declare model: VbaTrustModel;
	declare locale: string;
	declare strings: Partial<VbaUiStrings> | null;
	declare detailsOpen: boolean;

	constructor() {
		super();
		this.model = { kind: 'disabled' };
		this.locale = '';
		this.strings = null;
		this.detailsOpen = false;
	}

	/** Bring a blocked Run command to the consent control, or to Details on a blocked file. */
	focusConsent(): void {
		const message = this.renderRoot.querySelector('office-ui-message-bar');
		const action = message?.shadowRoot?.querySelector<HTMLElement>('button.action');
		(action ?? this.renderRoot.querySelector<HTMLElement>('button.details'))?.focus();
	}

	private toggleDetails(open = !this.detailsOpen): void {
		if (open === this.detailsOpen) return;
		this.detailsOpen = open;
		this.fire(VBA_TRUST_EVENTS.details, { open });
		if (!open) this.renderRoot.querySelector<HTMLElement>('button.details')?.focus();
	}

	private onRequest(event: Event): void {
		event.stopPropagation();
		const { id } = (event as CustomEvent<{ id: 'action' | 'close' }>).detail;
		if (id === 'action' && this.model.kind !== 'suspicious' && this.model.kind !== 'internet')
			this.fire(VBA_TRUST_EVENTS.enable, { model: this.model });
		else if (id === 'close') this.fire(VBA_TRUST_EVENTS.dismiss, { model: this.model });
	}

	private onKey(event: KeyboardEvent): void {
		if (event.key === 'Escape' && this.detailsOpen) {
			event.preventDefault();
			event.stopPropagation();
			this.toggleDetails(false);
		}
	}

	protected override willUpdate(changed: PropertyValues<this>): void {
		this.setAttribute('data-kind', this.model.kind);
		if (changed.has('model') && changed.get('model') !== undefined) this.detailsOpen = false;
	}

	protected override render() {
		const t = vbaTranslator(vbaUiStrings(this.locale, this.strings));
		const autoExec = this.model.autoExec ?? [];
		return html`<office-ui-message-bar
				.state=${vbaTrustBarState(this.model, t)}
				@office-message-bar-request=${this.onRequest}
				@keydown=${this.onKey}
				><button
					type="button"
					class="details"
					aria-expanded=${this.detailsOpen ? 'true' : 'false'}
					aria-controls="details"
					@click=${() => this.toggleDetails()}
					>${t('details')}</button
				></office-ui-message-bar
			><section
				@keydown=${this.onKey}
				id="details"
				class="details-panel"
				aria-labelledby="details-title"
				?hidden=${!this.detailsOpen}
				><h3 id="details-title">${t('autoExecTitle')}</h3>${
					autoExec.length
						? html`<p>${t('autoExecIntro')}</p
								><ul
									>${autoExec.map((name) => html`<li><code>${name}</code></li>`)}</ul
								>`
						: html`<p>${t('autoExecNone')}</p>`
				}${this.model.publisher ? html`<p class="publisher">${this.model.publisher}</p>` : nothing}</section
			>`;
	}
}

export const defineVbaTrustBar = definer('office-ui-vba-trust-bar', () => OfficeUiVbaTrustBar, [
	defineMessageBar,
]);
