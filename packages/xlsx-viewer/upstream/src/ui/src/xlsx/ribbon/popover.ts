/**
 * Ribbon popovers (menus, lists, the colour grid, galleries): one open at a time, fixed to the
 * viewport so the ribbon's overflow clipping never cuts them, dismissed by Escape, a press
 * elsewhere or a choice. Mirrors docx-viewer's ribbon-popover.ts.
 */
import { composedWithin } from '../../composed';
import { ribbonIcon } from './icons';
import {
	centreInList,
	hideFromTopLayer,
	placePopover,
	showInTopLayer,
} from '../../ribbon/top-layer';

let closeOpen: (() => void) | undefined;
let open: HTMLElement | undefined;

/** Closes whichever ribbon popover is open, or only one inside `scope`. */
export function closeRibbonPopover(scope?: Node): void {
	if (!scope || composedWithin(open, scope)) closeOpen?.();
}

export function isPopoverOpen(): boolean {
	return closeOpen !== undefined;
}

/**
 * Shows `pop` under `anchor` (appended to the anchor's shadow root). Returns false, closing it,
 * when the same anchor was already open, so a caret works as a toggle.
 */
export function mountPopover(
	anchor: HTMLElement,
	pop: HTMLElement,
	expanded: HTMLElement = anchor,
	onClose?: () => void,
): boolean {
	const wasOpen = expanded.getAttribute('aria-expanded') === 'true';
	closeOpen?.();
	if (wasOpen) return false;
	const doc = anchor.ownerDocument;
	const view = doc.defaultView;
	const box = anchor.getBoundingClientRect();
	pop.style.left = `${Math.max(4, box.left)}px`;
	pop.style.top = `${box.bottom + 2}px`;
	const root = anchor.getRootNode();
	(root instanceof ShadowRoot ? root : doc.body).append(pop);
	showInTopLayer(pop);
	placePopover(pop, box);
	expanded.setAttribute('aria-expanded', 'true');
	open = pop;
	const outside = (event: Event) => {
		const path = event.composedPath();
		if (!path.includes(pop) && !path.includes(anchor)) closeOpen?.();
	};
	const escape = (event: KeyboardEvent) => {
		if (event.key !== 'Escape') return;
		event.stopPropagation();
		closeOpen?.();
		expanded.focus();
	};
	// Its anchor moves when the window resizes (a group may fold), so it closes rather than float.
	const resized = () => closeOpen?.();
	doc.addEventListener('pointerdown', outside, true);
	doc.addEventListener('keydown', escape, true);
	view?.addEventListener('resize', resized);
	closeOpen = () => {
		const active = root instanceof ShadowRoot ? root.activeElement : doc.activeElement;
		const restoreFocus = active !== null && pop.contains(active);
		doc.removeEventListener('pointerdown', outside, true);
		doc.removeEventListener('keydown', escape, true);
		view?.removeEventListener('resize', resized);
		hideFromTopLayer(pop);
		pop.remove();
		expanded.setAttribute('aria-expanded', 'false');
		closeOpen = open = undefined;
		if (restoreFocus && expanded.isConnected) expanded.focus({ preventScroll: true });
		onClose?.();
	};
	return true;
}

/** Up/Down (and Home/End) move focus through `items`, wrapping. */
export function arrowNavigation(container: HTMLElement, selector: string): void {
	container.addEventListener('keydown', (event) => {
		const items = [...container.querySelectorAll<HTMLElement>(selector)].filter(
			(item) => !(item as HTMLButtonElement).disabled,
		);
		if (!items.length) return;
		const at = items.indexOf(event.target as HTMLElement);
		const next =
			event.key === 'ArrowDown'
				? at + 1
				: event.key === 'ArrowUp'
					? at - 1
					: event.key === 'Home'
						? 0
						: event.key === 'End'
							? items.length - 1
							: Number.NaN;
		if (Number.isNaN(next)) return;
		event.preventDefault();
		items[(next + items.length) % items.length]?.focus();
	});
}

export type MenuEntry =
	| {
			label: string;
			icon?: string;
			shortcut?: string;
			disabled?: boolean;
			reason?: string;
			checked?: boolean;
			run(): void;
	  }
	| { separator: true };

/** A vertical command menu under `anchor`; the first enabled item takes focus. */
export function openMenu(
	anchor: HTMLElement,
	entries: MenuEntry[],
	label = '',
): HTMLElement | null {
	const doc = anchor.ownerDocument;
	const pop = doc.createElement('div');
	pop.className = 'ribbon-popover ribbon-menu-list';
	pop.setAttribute('role', 'menu');
	if (label) pop.setAttribute('aria-label', label);
	for (const entry of entries) {
		if ('separator' in entry) {
			const line = doc.createElement('div');
			line.setAttribute('role', 'separator');
			pop.append(line);
			continue;
		}
		const item = doc.createElement('button');
		item.type = 'button';
		item.setAttribute('role', entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
		if (entry.checked !== undefined) item.setAttribute('aria-checked', String(entry.checked));
		item.disabled = entry.disabled ?? false;
		if (item.disabled && entry.reason) {
			item.title = entry.reason;
			item.setAttribute('aria-description', entry.reason);
		}
		const icon = doc.createElement('span');
		icon.className = 'ribbon-menu-icon';
		if (entry.icon) icon.append(ribbonIcon(doc, entry.icon, 16));
		const text = doc.createElement('span');
		text.textContent = entry.label;
		item.append(icon, text);
		if (entry.shortcut) {
			const keys = doc.createElement('span');
			keys.className = 'ribbon-menu-shortcut';
			keys.textContent = entry.shortcut;
			item.append(keys);
		}
		item.addEventListener('mousedown', (event) => event.preventDefault());
		item.addEventListener('click', () => {
			closeRibbonPopover();
			entry.run();
		});
		pop.append(item);
	}
	arrowNavigation(pop, '[role^="menuitem"]');
	if (!mountPopover(anchor, pop)) return null;
	pop.querySelector<HTMLButtonElement>('[role^="menuitem"]:not(:disabled)')?.focus();
	return pop;
}

/** A scrolling option list under a combo box with `current` marked; `preview` sets each font. */
export function openList(
	anchor: HTMLElement,
	items: readonly { value: string; label: string }[],
	current: string,
	choose: (value: string) => void,
	options: { preview?: boolean; expanded?: HTMLElement } = {},
): void {
	const doc = anchor.ownerDocument;
	const pop = doc.createElement('div');
	pop.className = 'ribbon-popover ribbon-list';
	pop.setAttribute('role', 'listbox');
	for (const { value, label } of items) {
		const item = doc.createElement('button');
		item.type = 'button';
		item.setAttribute('role', 'option');
		item.textContent = label;
		item.setAttribute('aria-selected', String(value === current));
		if (options.preview) item.style.fontFamily = `"${value}", sans-serif`;
		item.addEventListener('mousedown', (event) => event.preventDefault());
		item.addEventListener('click', () => {
			closeRibbonPopover();
			choose(value);
		});
		pop.append(item);
	}
	arrowNavigation(pop, '[role="option"]');
	if (!mountPopover(anchor, pop, options.expanded ?? anchor)) return;
	const selected =
		pop.querySelector<HTMLElement>('[aria-selected="true"]') ??
		pop.querySelector<HTMLElement>('[role="option"]');
	if (selected) centreInList(pop, selected);
	selected?.focus({ preventScroll: true });
}
