/**
 * Promise APIs for VBA's modal functions, for a macro session to await: `showVbaMsgBox` resolves
 * MsgBox's return value and `showVbaInputBox` InputBox's text. They share the app's message
 * dialog queue, so a macro's boxes and the app's own confirmations never overlap.
 *
 * @module vba/vba-dialogs
 */
import { queueMessageDialog, type MessageDialogHost } from '../controls';
import { defineVbaInputBox, type OfficeUiVbaInputBox } from './inputbox';
import { defineVbaMsgBox, type OfficeUiVbaMsgBox, type VbaMsgBoxResultDetail } from './msgbox';
import type { VbMsgBoxResultValue } from './msgbox-style';
import { vbaUiStrings, type VbaUiStrings } from './strings/index';

interface VbaBoxOptions {
	/** The prompt; newlines are kept. */
	prompt: string;
	/** The title bar text; the host's application name (or "Visual Basic") when omitted. */
	title?: string;
	/** Display locale of the captions (OK, Cancel, Yes...). */
	locale?: string;
	strings?: Partial<VbaUiStrings>;
	signal?: AbortSignal;
}

export interface VbaMsgBoxOptions extends VbaBoxOptions {
	/** MsgBox's `Buttons` argument, a `VbMsgBoxStyle` sum (`vbYesNo + vbQuestion`). Default 0. */
	buttons?: number;
}

export interface VbaInputBoxOptions extends VbaBoxOptions {
	/** The text the box starts with (InputBox's `Default`). */
	defaultValue?: string;
}

/** What an InputBox answered: `cancelled` tells Cancel from OK with an empty box. */
export interface VbaInputBoxAnswer {
	cancelled: boolean;
	value: string;
}

/**
 * Show VBA's MsgBox in `host` (see `MessageDialogHost`) and resolve its return value: `vbOK` (1)
 * ... `vbNo` (7). Resolves 0 when there is no DOM, or when the box is removed unanswered (a
 * session that stops a macro removes it), so the caller can end the macro.
 */
export function showVbaMsgBox(
	host: MessageDialogHost,
	options: VbaMsgBoxOptions,
): Promise<VbMsgBoxResultValue | 0> {
	return queueMessageDialog<VbMsgBoxResultValue | 0>({
		tag: 'office-ui-vba-msgbox',
		define: defineVbaMsgBox,
		host,
		...(options.signal ? { signal: options.signal } : {}),
		fallback: 0,
		result: (detail) => (detail as VbaMsgBoxResultDetail).button ?? 0,
		configure: (element) => {
			const box = element as OfficeUiVbaMsgBox;
			box.buttons = options.buttons ?? 0;
			box.locale = options.locale ?? '';
			box.strings = options.strings ?? null;
			box.heading = options.title ?? '';
			box.message = options.prompt;
		},
	});
}

/** Show VBA's InputBox and resolve what was answered, telling Cancel apart. */
export function askVbaInputBox(
	host: MessageDialogHost,
	options: VbaInputBoxOptions,
): Promise<VbaInputBoxAnswer> {
	return queueMessageDialog<VbaInputBoxAnswer>({
		tag: 'office-ui-vba-inputbox',
		define: defineVbaInputBox,
		host,
		...(options.signal ? { signal: options.signal } : {}),
		fallback: { cancelled: true, value: '' },
		result: (detail) => ({ cancelled: !detail.confirmed, value: detail.value }),
		configure: (element) => {
			const box = element as OfficeUiVbaInputBox;
			box.locale = options.locale ?? '';
			box.strings = options.strings ?? null;
			box.heading = options.title || vbaUiStrings(options.locale, options.strings).defaultTitle;
			box.message = options.prompt;
			box.value = options.defaultValue ?? '';
		},
	});
}

/** Show VBA's InputBox and resolve its return value: the text for OK, `""` for Cancel. */
export async function showVbaInputBox(
	host: MessageDialogHost,
	options: VbaInputBoxOptions,
): Promise<string> {
	return (await askVbaInputBox(host, options)).value;
}
