import { html, type TemplateResult } from 'lit';
import {
	OfficeUiMessageDialog,
	controlStyles,
	definer,
	type OfficeMessageDialogResult,
} from '../controls';
import { msgBoxIcon } from './icons';
import css from './msgbox.css?raw';
import { vbaMsgBoxLayout, type VbMsgBoxResultValue } from './msgbox-style';
import { vbaTranslator, vbaUiStrings, type VbaUiStrings } from './strings/index';

/** The MsgBox result event's detail: the base result plus the `VbMsgBoxResult` chosen. */
export interface VbaMsgBoxResultDetail extends OfficeMessageDialogResult {
	/** `vbOK` (1) ... `vbNo` (7); 0 when the box was removed before anything was chosen. */
	button: VbMsgBoxResultValue | 0;
}

const ICON_LABEL = {
	critical: 'iconCritical',
	question: 'iconQuestion',
	exclamation: 'iconExclamation',
	information: 'iconInformation',
} as const;

/**
 * `<office-ui-vba-msgbox>`: VBA's `MsgBox`, built on `<office-ui-message-dialog>` (the same modal
 * top-layer box, focus trap and focus return). `buttons` is MsgBox's `Buttons` argument (a
 * `VbMsgBoxStyle` sum): it picks the button set, the icon, the default button and the reading
 * order. `heading` is the title and `message` the prompt. Escape answers Cancel, or OK when OK is
 * the only button, and does nothing for Yes/No and Abort/Retry/Ignore; Enter presses the focused
 * (default) button. Emits `office-vba-msgbox-result` once with {@link VbaMsgBoxResultDetail}.
 * Captions come from `locale` (and a `strings` override). Use `showVbaMsgBox` rather than
 * creating it by hand.
 */
export class OfficeUiVbaMsgBox extends OfficeUiMessageDialog {
	static override resultEvent = 'office-vba-msgbox-result';
	// The message dialog's sheets, then this one's (the shared basics are already among them).
	static override styles = [...OfficeUiMessageDialog.styles, ...controlStyles(css).slice(1)];
	static override properties = {
		...OfficeUiMessageDialog.properties,
		buttons: { type: Number },
		locale: { type: String },
		strings: { attribute: false },
	};
	declare buttons: number;
	declare locale: string;
	declare strings: Partial<VbaUiStrings> | null;
	private answer: VbMsgBoxResultValue | 0 = 0;

	constructor() {
		super();
		this.kind = 'alert';
		this.buttons = 0;
		this.locale = '';
		this.strings = null;
	}

	private get layout() {
		return vbaMsgBoxLayout(this.buttons);
	}

	/** Answer with `result`, the value of one of the box's buttons. */
	choose(result: VbMsgBoxResultValue): void {
		if (!this.layout.buttons.some((button) => button.result === result)) return;
		this.answer = result;
		this.finish(true);
	}

	protected override resultDetail(confirmed: boolean): VbaMsgBoxResultDetail {
		return { confirmed, value: String(this.answer), button: this.answer };
	}

	protected override dismiss(reason: 'escape' | 'backdrop'): void {
		const escape = this.layout.escapeResult;
		if (reason === 'escape' && escape !== null) this.choose(escape);
	}

	protected override accept(): void {
		const { buttons, defaultIndex } = this.layout;
		const button = buttons[defaultIndex];
		if (button) this.choose(button.result);
	}

	protected override initialFocus(): HTMLElement | null {
		return this.renderRoot.querySelector<HTMLElement>('button[data-default]');
	}

	protected override renderContent(title: string, body: string): TemplateResult {
		const t = vbaTranslator(vbaUiStrings(this.locale, this.strings));
		const layout = this.layout;
		const heading = this.heading || t('defaultTitle');
		return html`<h2 id=${title}>${heading}</h2>
			<div
				id=${body}
				class=${layout.alignEnd ? 'message-row end' : 'message-row'}
				dir=${layout.rtl ? 'rtl' : 'auto'}
				>${layout.icon ? msgBoxIcon(layout.icon, t(ICON_LABEL[layout.icon])) : ''}<p class="message"
					>${this.message}</p
				></div
			>
			<div class="actions" dir=${layout.rtl ? 'rtl' : 'ltr'}
				>${layout.buttons.map(
					(button, index) =>
						html`<button
							type="button"
							class=${index === layout.defaultIndex ? 'default' : ''}
							?data-default=${index === layout.defaultIndex}
							data-result=${button.result}
							@click=${() => this.choose(button.result)}
							>${t(button.label)}</button
						>`,
				)}</div
			>`;
	}
}

export const defineVbaMsgBox = definer('office-ui-vba-msgbox', () => OfficeUiVbaMsgBox);
