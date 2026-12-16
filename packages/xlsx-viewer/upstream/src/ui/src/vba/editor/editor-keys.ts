/**
 * Keyboard helpers of the VBA editor: arrow keys within a toolbar or tab list (one Tab stop
 * each), F6 between the editor's regions, and Tab kept inside the editor while it is modal.
 *
 * @module vba/editor/editor-keys
 */
import { containsComposed, modalActiveElement, modalFocusableElements } from '../../controls';
import type { OfficeUiVbaTrustBar } from '../trust-bar';

/** Arrow keys, Home and End move focus among `items` (the enabled ones); true when handled. */
export function roveFocus(event: KeyboardEvent, items: readonly HTMLElement[], vertical = false) {
	const enabled = items.filter((item) => !(item as HTMLButtonElement).disabled);
	if (!enabled.length) return false;
	const root = enabled[0]!.getRootNode() as Document | ShadowRoot;
	const at = enabled.indexOf(modalActiveElement(root) as HTMLElement);
	const next = vertical ? 'ArrowDown' : 'ArrowRight';
	const previous = vertical ? 'ArrowUp' : 'ArrowLeft';
	let target: HTMLElement | undefined;
	if (event.key === next) target = enabled[(at + 1) % enabled.length];
	else if (event.key === previous) target = enabled[(at - 1 + enabled.length) % enabled.length];
	else if (event.key === 'Home') target = enabled[0];
	else if (event.key === 'End') target = enabled.at(-1);
	if (!target) return false;
	event.preventDefault();
	keepTabStop(items, target);
	target.focus();
	return true;
}

/** Make `current` the one Tab stop among `items` (the first enabled one when it is missing). */
export function keepTabStop(items: readonly HTMLElement[], current?: HTMLElement | null): void {
	const enabled = items.filter((item) => !(item as HTMLButtonElement).disabled);
	const stop = current && enabled.includes(current) ? current : enabled[0];
	for (const item of items) item.tabIndex = item === stop ? 0 : -1;
}

/** The editor's regions in F6 order: explorer, code, bottom panel, toolbar (shown ones only). */
export function editorRegions(root: ShadowRoot | HTMLElement, code: HTMLElement | null) {
	return [
		root.querySelector<HTMLElement>('office-ui-vba-project-tree'),
		code,
		root.querySelector<HTMLElement>('.bottom'),
		root.querySelector<HTMLElement>('.toolbar'),
		root
			.querySelector<HTMLSlotElement>('slot[name="macro-trust"]')
			?.assignedElements()
			.find(
				(element): element is OfficeUiVbaTrustBar =>
					element.localName === 'office-ui-vba-trust-bar',
			),
	].filter((region): region is HTMLElement => !!region && !region.closest('[hidden]'));
}

/** Focus a region's own Tab stop (the code pane focuses its text). */
export function focusRegion(region: HTMLElement | undefined): void {
	if (!region) return;
	if (region.localName === 'office-ui-vba-code-pane')
		(region as HTMLElement & { focusCode(): void }).focusCode();
	else if (region.localName === 'office-ui-vba-project-tree')
		region.shadowRoot?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
	else if (region.localName === 'office-ui-vba-trust-bar')
		(region as OfficeUiVbaTrustBar).focusConsent();
	else region.querySelector<HTMLElement>('[tabindex="0"], button:not([disabled])')?.focus();
}

/** Arrow keys inside the toolbar or the bottom tab list (a tab follows focus); true when handled. */
export function roveEditor(root: ShadowRoot | HTMLElement, event: KeyboardEvent): boolean {
	const doc = root.ownerDocument ?? document;
	const active = modalActiveElement(doc);
	for (const [list, items] of [
		['.toolbar', '.toolbar .tool'],
		['.tabs', '.tabs [role="tab"]'],
	] as const) {
		const container = root.querySelector<HTMLElement>(list);
		if (!container || !active || !containsComposed(container, active)) continue;
		const handled = roveFocus(event, [...root.querySelectorAll<HTMLElement>(items)]);
		if (handled && list === '.tabs') (modalActiveElement(doc) as HTMLElement | null)?.click();
		return handled;
	}
	return false;
}

/** The index of the region holding focus, or -1. */
export function regionOf(regions: readonly (HTMLElement | null)[], active: Element | null): number {
	return regions.findIndex((region) => !!region && containsComposed(region, active));
}

/** Tab and Shift+Tab wrap inside `panel` (the editor shown as a modal dialog). */
export function trapTab(event: KeyboardEvent, panel: HTMLElement): void {
	if (event.key !== 'Tab' || event.defaultPrevented) return;
	const stops = modalFocusableElements(panel);
	if (!stops.length) return;
	const active = modalActiveElement(panel.getRootNode() as Document | ShadowRoot);
	const first = stops[0]!;
	const last = stops.at(-1)!;
	if (event.shiftKey && (active === first || active === panel)) {
		event.preventDefault();
		last.focus();
	} else if (!event.shiftKey && active === last) {
		event.preventDefault();
		first.focus();
	}
}

/**
 * Whether a key event comes from a modal box opened over the editor (the Remove confirmation, a
 * MsgBox): the editor's own keys (F5, F6, Tab kept inside) must leave it alone. `window` is the
 * editor's own window, which is a modal dialog itself when the editor is.
 */
export function fromNestedModal(event: Event, window: Element | null): boolean {
	for (const node of event.composedPath()) {
		if (node === window) return false;
		if (!(node instanceof Element)) continue;
		if (
			node.localName === 'office-ui-message-dialog' ||
			node.matches('dialog[open], [aria-modal="true"], [role="alertdialog"]')
		)
			return true;
	}
	return false;
}
