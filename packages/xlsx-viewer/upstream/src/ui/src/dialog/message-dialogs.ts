import {
	defineMessageDialog,
	type OfficeUiMessageDialog,
	type OfficeMessageDialogKind,
	type OfficeMessageDialogResult,
	type OfficeMessageDialogTone,
} from './message-dialog';

/**
 * Where to mount a dialog so it inherits the host's tokens: an element (the dialog goes into its own
 * shadow root when it has one, else to its nearest `[data-office-theme]` ancestor, else to the shadow
 * root or document it lives in), a
 * shadow root, or a document. Omit it to use the page's `document.body`.
 */
export type MessageDialogHost = Node | null | undefined;

export interface MessageDialogOptions {
	/** Translated heading; also the dialog's accessible name. */
	title: string;
	/** Translated body text; newlines are kept. */
	message: string;
	/** Translated name of the confirm button (English "OK" by default). */
	confirmLabel?: string;
	/** Translated name of the Cancel button (English "Cancel" by default). */
	cancelLabel?: string;
	/** `danger` styles the confirm button as destructive and focuses Cancel first. */
	tone?: OfficeMessageDialogTone;
	/** Where to mount; see {@link MessageDialogHost}. */
	host?: MessageDialogHost;
	/** Closes the dialog, or skips it if queued, when the calling operation ends. */
	signal?: AbortSignal;
}

export interface PromptDialogOptions extends MessageDialogOptions {
	/** Use a masked input and omit its contents from the dialog result event. */
	password?: boolean;
	/** Translated caption above the input (also its accessible name). */
	label?: string;
	defaultValue?: string;
	placeholder?: string;
}

/**
 * One dialog waiting its turn: the tag to create, how to fill it in, and where its result goes.
 * Every promise API that shows a message-style dialog (these and the VBA MsgBox and InputBox) goes
 * through one queue, so only one such dialog is ever open and each shows in call order.
 */
export interface QueuedMessageDialog<R> {
	/** A registered tag whose class extends `OfficeUiMessageDialog` (its `resultEvent` is read). */
	tag: string;
	/** Defines `tag`; called before the element is created. */
	define(): void;
	host?: MessageDialogHost;
	/** Fill in the created element before it is connected. */
	configure(dialog: HTMLElement): void;
	/** The answer for the element's result event detail. */
	result(detail: OfficeMessageDialogResult): R;
	/** The answer when there is no DOM to show the dialog in. */
	fallback: R;
	signal?: AbortSignal;
}

interface Pending {
	run(done: () => void): void;
}

const queue: Pending[] = [];
let active = false;

function mountPoint(host: MessageDialogHost): Node | null {
	const doc = typeof document === 'undefined' ? undefined : document;
	if (!host) return doc?.body ?? null;
	if (host instanceof ShadowRoot) return host;
	if (host instanceof Document) return host.body;
	if (host instanceof Element) {
		// An app that renders into its own shadow root hosts the dialog there, so it shares the
		// app's stacking and tokens (light children of such an element would not be rendered).
		if (host.shadowRoot) return host.shadowRoot;
		const themed = host.closest('[data-office-theme]');
		if (themed) return themed.shadowRoot ?? themed;
		const root = host.getRootNode();
		return root instanceof ShadowRoot ? root : (host.ownerDocument.body ?? null);
	}
	return doc?.body ?? null;
}

/**
 * A dialog element for `parent`'s document, or null when the tag is not an upgraded custom element
 * there. The tag can be registered to another copy of this module's class (two bundles of
 * `ooxml-ui` on one page, or a test runner that re-imports modules into one DOM), which
 * `instanceof` would reject; that copy has the same API, so the class the registry holds is the
 * one checked.
 */
function createDialog(parent: Node, tag: string): OfficeUiMessageDialog | null {
	const doc = parent.ownerDocument ?? (parent instanceof Document ? parent : null);
	const registered = doc?.defaultView?.customElements?.get(tag);
	const dialog = doc?.createElement(tag) ?? null;
	if (!dialog || !registered || !(dialog instanceof registered)) {
		return null;
	}
	return dialog as OfficeUiMessageDialog;
}

function show<R>(request: QueuedMessageDialog<R>, settle: (value: R) => void): void {
	if (request.signal?.aborted) return settle(request.fallback);
	const parent = mountPoint(request.host);
	if (!parent) return settle(request.fallback);
	request.define();
	const dialog = createDialog(parent, request.tag);
	if (!dialog) return settle(request.fallback);
	request.configure(dialog);
	const { resultEvent } = dialog.constructor as typeof OfficeUiMessageDialog;
	const close = (value: R): void => {
		dialog.removeEventListener(resultEvent, onResult);
		request.signal?.removeEventListener('abort', onAbort);
		// Remove first so focus returns to the invoker before the caller continues.
		dialog.remove();
		settle(value);
	};
	const onAbort = (): void => close(request.fallback);
	const onResult = (event: Event): void => {
		event.stopPropagation();
		const detail = (event as CustomEvent<OfficeMessageDialogResult>).detail;
		close(request.result(detail));
	};
	dialog.addEventListener(resultEvent, onResult);
	request.signal?.addEventListener('abort', onAbort, { once: true });
	parent.appendChild(dialog);
}

function next(): void {
	if (active) return;
	const pending = queue.shift();
	if (!pending) return;
	active = true;
	let settled = false;
	pending.run(() => {
		if (settled) return;
		settled = true;
		active = false;
		next();
	});
}

/**
 * Show a message-style dialog after the ones already queued and resolve with its answer. Products
 * use the typed helpers (`confirmDialog`, `showVbaMsgBox`...); this is what they share.
 */
export function queueMessageDialog<R>(request: QueuedMessageDialog<R>): Promise<R> {
	return new Promise((resolve) => {
		queue.push({
			run: (done) => {
				let answered = false;
				const settle = (value: R): void => {
					if (answered) return;
					answered = true;
					// Resolve before the next dialog starts, so answers arrive in call order even
					// when the next one settles at once (its fallback, with no DOM).
					resolve(value);
					done();
				};
				try {
					show(request, settle);
				} catch {
					// A definition or configuration that throws must not keep the queue busy.
					settle(request.fallback);
				}
			},
		});
		next();
	});
}

function ask(
	kind: OfficeMessageDialogKind,
	options: MessageDialogOptions & Partial<PromptDialogOptions>,
): Promise<OfficeMessageDialogResult> {
	let masked: OfficeUiMessageDialog | undefined;
	return queueMessageDialog({
		tag: 'office-ui-message-dialog',
		define: defineMessageDialog,
		host: options.host,
		...(options.signal ? { signal: options.signal } : {}),
		fallback: { confirmed: false, value: '' },
		result: (detail) => {
			if (!masked) return detail;
			const value = masked.takePassword();
			return { confirmed: detail.confirmed, value: detail.confirmed ? value : '' };
		},
		configure: (element) => {
			const dialog = element as OfficeUiMessageDialog;
			if (kind === 'prompt' && options.password) {
				if (typeof dialog.takePassword !== 'function')
					throw new Error('Masked prompts are unavailable.');
				masked = dialog;
				dialog.passwordPrompt = true;
			}
			dialog.kind = kind;
			dialog.tone = options.tone ?? 'default';
			dialog.heading = options.title;
			dialog.message = options.message;
			if (options.confirmLabel) dialog.confirmLabel = options.confirmLabel;
			if (options.cancelLabel) dialog.cancelLabel = options.cancelLabel;
			if (options.label) dialog.inputLabel = options.label;
			dialog.value = masked ? '' : (options.defaultValue ?? '');
			dialog.placeholder = options.placeholder ?? '';
		},
	});
}

/**
 * Ask a yes/no question in an in-app dialog. Resolves `true` for the confirm button or Enter and
 * `false` for Cancel, Escape, the backdrop, or when there is no DOM. Calls made while a dialog is
 * open are queued and shown one after another in call order, so every promise resolves exactly once.
 */
export async function confirmDialog(options: MessageDialogOptions): Promise<boolean> {
	return (await ask('confirm', options)).confirmed;
}

/** Ask for a line of text. Resolves the text on confirm (not trimmed) or `null` when cancelled. */
export async function promptDialog(options: PromptDialogOptions): Promise<string | null> {
	const result = await ask('prompt', options);
	return result.confirmed ? result.value : null;
}

/** Tell the user something; resolves when it is dismissed (button, Enter, Escape or backdrop). */
export async function alertDialog(options: MessageDialogOptions): Promise<void> {
	await ask('alert', options);
}
