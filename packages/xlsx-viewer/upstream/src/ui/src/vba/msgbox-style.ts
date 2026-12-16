/**
 * VBA's `MsgBox` arguments as data: the `Buttons` argument's bit fields (button set, icon,
 * default button, modality, alignment) decoded into what the dialog shows, and the values the
 * function returns. Numbers follow the VBA language reference (`VbMsgBoxStyle`, `VbMsgBoxResult`).
 *
 * @module vba/msgbox-style
 */
import type { VbaUiStringKey } from './strings/index';

/** `VbMsgBoxStyle` constants. */
export const VbMsgBoxStyle = {
	vbOKOnly: 0,
	vbOKCancel: 1,
	vbAbortRetryIgnore: 2,
	vbYesNoCancel: 3,
	vbYesNo: 4,
	vbRetryCancel: 5,
	vbCritical: 16,
	vbQuestion: 32,
	vbExclamation: 48,
	vbInformation: 64,
	vbDefaultButton1: 0,
	vbDefaultButton2: 256,
	vbDefaultButton3: 512,
	vbDefaultButton4: 768,
	vbApplicationModal: 0,
	vbSystemModal: 4096,
	vbMsgBoxHelpButton: 16384,
	vbMsgBoxSetForeground: 65536,
	vbMsgBoxRight: 524288,
	vbMsgBoxRtlReading: 1048576,
} as const;

/** `VbMsgBoxResult` constants: what `MsgBox` returns. */
export const VbMsgBoxResult = {
	vbOK: 1,
	vbCancel: 2,
	vbAbort: 3,
	vbRetry: 4,
	vbIgnore: 5,
	vbYes: 6,
	vbNo: 7,
} as const;

export type VbMsgBoxResultValue = (typeof VbMsgBoxResult)[keyof typeof VbMsgBoxResult];
export type VbaMsgBoxIcon = 'critical' | 'question' | 'exclamation' | 'information';

export interface VbaMsgBoxButton {
	/** The caption's key in the VBA strings. */
	label: VbaUiStringKey;
	/** What `MsgBox` returns when it is chosen. */
	result: VbMsgBoxResultValue;
}

/** A decoded `Buttons` argument. */
export interface VbaMsgBoxLayout {
	buttons: readonly VbaMsgBoxButton[];
	icon: VbaMsgBoxIcon | null;
	/** Index into `buttons` of the default (first focused) button. */
	defaultIndex: number;
	/**
	 * What Escape returns: Cancel when the set has one, OK for `vbOKOnly`, and null (Escape does
	 * nothing) for `vbYesNo` and `vbAbortRetryIgnore`, as the Windows message box behaves.
	 */
	escapeResult: VbMsgBoxResultValue | null;
	/** `vbMsgBoxRight`: text aligned to the end. */
	alignEnd: boolean;
	/** `vbMsgBoxRtlReading`: right-to-left reading order. */
	rtl: boolean;
	/** `vbMsgBoxHelpButton` was asked for; there is no help file to open, so no Help button is shown. */
	helpRequested: boolean;
}

const { vbOK, vbCancel, vbAbort, vbRetry, vbIgnore, vbYes, vbNo } = VbMsgBoxResult;
const ok: VbaMsgBoxButton = { label: 'ok', result: vbOK };
const cancel: VbaMsgBoxButton = { label: 'cancel', result: vbCancel };
const yes: VbaMsgBoxButton = { label: 'yes', result: vbYes };
const no: VbaMsgBoxButton = { label: 'no', result: vbNo };
const retry: VbaMsgBoxButton = { label: 'retry', result: vbRetry };

/** The button sets by the low nibble of `Buttons`; an unknown set shows OK alone. */
const SETS: readonly (readonly VbaMsgBoxButton[])[] = [
	[ok],
	[ok, cancel],
	[{ label: 'abort', result: vbAbort }, retry, { label: 'ignore', result: vbIgnore }],
	[yes, no, cancel],
	[yes, no],
	[retry, cancel],
];

const ICONS: readonly (VbaMsgBoxIcon | null)[] = [
	null,
	'critical',
	'question',
	'exclamation',
	'information',
];

/** Decode `MsgBox`'s `Buttons` argument (a `VbMsgBoxStyle` sum; non-integers are truncated). */
export function vbaMsgBoxLayout(style = 0): VbaMsgBoxLayout {
	const bits = Number.isFinite(style) ? Math.trunc(style) >>> 0 : 0;
	const buttons = SETS[bits & 0xf] ?? SETS[0]!;
	const icon = ICONS[(bits >> 4) & 0xf] ?? null;
	const wanted = (bits >> 8) & 0xf;
	const defaultIndex = wanted < buttons.length ? wanted : 0;
	const cancels = buttons.find((button) => button.result === vbCancel);
	const escapeResult = cancels ? vbCancel : buttons.length === 1 ? vbOK : null;
	return {
		buttons,
		icon,
		defaultIndex,
		escapeResult,
		alignEnd: (bits & VbMsgBoxStyle.vbMsgBoxRight) !== 0,
		rtl: (bits & VbMsgBoxStyle.vbMsgBoxRtlReading) !== 0,
		helpRequested: (bits & VbMsgBoxStyle.vbMsgBoxHelpButton) !== 0,
	};
}
