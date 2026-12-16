import type { PropertyValues } from 'lit';
import { OfficeUiMessageDialog, definer } from '../controls';
import { vbaUiStrings, type VbaUiStrings } from './strings/index';

/**
 * `<office-ui-vba-inputbox>`: VBA's `InputBox`, the message dialog's prompt kind with VBA's
 * defaults: `heading` is the title (the host's application name when empty), `message` the
 * prompt and `value` the default text. OK and then Cancel are captioned from `locale` (and a `strings`
 * override). Emits `office-vba-inputbox-result` once with `{ confirmed, value }`: the typed text
 * for OK or Enter, and `""` for Cancel or Escape, which is what `InputBox` returns. Use
 * `showVbaInputBox` rather than creating it by hand.
 */
export class OfficeUiVbaInputBox extends OfficeUiMessageDialog {
	static override resultEvent = 'office-vba-inputbox-result';
	static override properties = {
		...OfficeUiMessageDialog.properties,
		locale: { type: String },
		strings: { attribute: false },
	};
	declare locale: string;
	declare strings: Partial<VbaUiStrings> | null;

	constructor() {
		super();
		this.kind = 'prompt';
		this.locale = '';
		this.strings = null;
	}

	/** OK comes before Cancel, as in VBA's InputBox. */
	protected override get confirmFirst(): boolean {
		return true;
	}

	protected override willUpdate(changed: PropertyValues<this>): void {
		super.willUpdate(changed);
		const strings = vbaUiStrings(this.locale, this.strings);
		this.confirmLabel = strings.ok;
		this.cancelLabel = strings.cancel;
		if (!this.heading) this.heading = strings.defaultTitle;
	}
}

export const defineVbaInputBox = definer('office-ui-vba-inputbox', () => OfficeUiVbaInputBox);
