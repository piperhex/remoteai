// The context menu: the shared `office-ui-context-menu` element in controlled mode, appended to the
// shadow root. The element owns the DOM, keyboard navigation, type-ahead, viewport clamping and
// dismissal; this module translates the entries and runs the chosen one (items.ts decides what is
// offered).
import { defineContextMenu } from '../../controls';
import type { OfficeMenuItem, OfficeMenuState } from '../../controls';
import { unavailableReason, type EditorContext } from 'ooxml-core/xlsx/ui';
import type { MenuEntry } from 'ooxml-core/xlsx/ui';
import { visibleMenuEntries } from './hidden';
import type { ExcelMenuCommand, ExcelMenuContext } from 'ooxml-core/xlsx/ui';
import { withHostMenuItems } from '../../embedding/host-menu';
import { nativeMenuChange, offerToHost, type MenuInputs } from './host-api';
import { withoutHiddenEntries } from 'ooxml-core/embedding';
import { hideFromTopLayer, showInTopLayer } from '../../ribbon/top-layer';

/**
 * Puts the controlled menu (a fixed box placed at viewport coordinates) in the top layer, so a host
 * ancestor's transform or containment cannot offset it. The popover's centring defaults are
 * cancelled first; the element keeps the position it already clamped into the window.
 */
function liftIntoTopLayer(element: HTMLElement): void {
	if (typeof element.showPopover !== 'function') return;
	const style = element.style;
	style.right = style.bottom = 'auto';
	style.margin = style.padding = '0';
	style.border = '0';
	style.background = 'transparent';
	style.overflow = 'visible';
	showInTopLayer(element);
}

export interface ContextMenuHandle {
	close(): void;
	readonly element: HTMLElement;
}

export interface OpenMenuOptions {
	onClose?: () => void;
	/** Called after an item ran or the menu was dismissed with Escape/Tab. */
	restoreFocus?: () => void;
	/** Host commands (`contextMenu.extraCommands`) and the context they run with. */
	host?: { commands: readonly ExcelMenuCommand[]; context: ExcelMenuContext };
	/**
	 * Lets the host replace this menu (`surfaceActions.onContextMenu`): which menu it is, and how to
	 * rebuild its entries when a choice runs.
	 */
	offer?: { input: MenuInputs; build: () => MenuEntry[] };
	/**
	 * A viewport y the menu's bottom edge sits at when it fits above it, as Excel opens the sheet
	 * tab menu above the tab strip rather than over the tab.
	 */
	above?: number;
}

const openMenus = new WeakMap<EditorContext, ContextMenuHandle>();

/** The menu currently open for a context, if any. */
export const currentContextMenu = (ctx: EditorContext): ContextMenuHandle | undefined =>
	openMenus.get(ctx);

/** Closes the menu open for a context, if any. */
export const closeContextMenu = (ctx: EditorContext): void => openMenus.get(ctx)?.close();

function entryDisabled(ctx: EditorContext, entry: MenuEntry): boolean {
	if (entry.disabled) return true;
	if (entry.command)
		return !ctx.commands.get(entry.command) || !ctx.commands.isEnabled(entry.command);
	return !entry.action;
}

export function openContextMenu(
	ctx: EditorContext,
	all: readonly MenuEntry[],
	x: number,
	y: number,
	options: OpenMenuOptions = {},
): ContextMenuHandle {
	openMenus.get(ctx)?.close();
	if (options.offer && offerToHost(ctx, options.offer.input, options.offer.build, x, y)) {
		options.restoreFocus?.();
		return { close: () => {}, element: ctx.host.ownerDocument.createElement('div') };
	}
	// Entries whose action the host hid are not offered, so they cannot run from the menu either.
	const change = options.offer
		? nativeMenuChange(ctx, options.offer.input, options.offer.build, x, y)
		: undefined;
	const shown = visibleMenuEntries(all, (id) => ctx.commands.isHidden(id));
	const entries = change?.hidden.size
		? withoutHiddenEntries(shown, (entry) => change.hidden.has(entry.id))
		: shown;
	const hostCommands = [...(options.host?.commands ?? []), ...(change?.commands ?? [])];
	if (entries.length === 0 && hostCommands.length === 0) {
		options.restoreFocus?.();
		return { close: () => {}, element: ctx.host.ownerDocument.createElement('div') };
	}
	defineContextMenu();
	const doc = ctx.host.ownerDocument;
	const win = doc.defaultView;
	const element = doc.createElement('office-ui-context-menu') as HTMLElement & {
		state: OfficeMenuState;
	};
	let closed = false;
	let disposeDismiss = (): void => {};

	const close = (restore = false) => {
		if (closed) return;
		closed = true;
		hideFromTopLayer(element);
		element.remove();
		disposeDismiss();
		if (openMenus.get(ctx) === handle) openMenus.delete(ctx);
		options.onClose?.();
		if (restore) options.restoreFocus?.();
	};
	const handle: ContextMenuHandle = { close: () => close(false), element };

	const rows: OfficeMenuItem[] = entries.map((entry) => {
		const disabled = entryDisabled(ctx, entry);
		const command = disabled && entry.command ? ctx.commands.get(entry.command) : undefined;
		const title = command && unavailableReason(ctx, command);
		return {
			id: entry.id,
			label: ctx.t(entry.label),
			disabled,
			...(title ? { title } : {}),
			...(entry.separatorBefore ? { separatorBefore: true } : {}),
			...(entry.checked === undefined ? {} : { checked: entry.checked }),
			...(entry.shortcut ? { shortcut: entry.shortcut } : {}),
		};
	});
	const extra = hostCommands.length
		? withHostMenuItems(rows, hostCommands, options.host?.context as ExcelMenuContext)
		: { items: rows, run: () => false };
	element.state = { x, y, label: ctx.t('Context menu'), items: extra.items };
	element.addEventListener('office-menu-request', (event) => {
		const id = (event as CustomEvent<{ id: string }>).detail.id;
		if (id.startsWith('host:')) {
			close(true);
			extra.run(id);
			return;
		}
		const entry = entries.find((candidate) => candidate.id === id);
		// Read-only and command state are checked again when the item runs, not when it was drawn.
		if (!entry || entryDisabled(ctx, entry)) return;
		close(true);
		if (entry.command) void ctx.commands.run(entry.command, entry.arg);
		else void entry.action?.();
	});
	// Escape and Tab return focus to the grid; an outside click leaves it where it landed.
	element.addEventListener('office-menu-close', (event) =>
		close((event as CustomEvent<{ reason: string }>).detail.reason !== 'outside'),
	);
	ctx.root.append(element);
	liftIntoTopLayer(element);
	if (options.above !== undefined) {
		const height = element.getBoundingClientRect().height;
		if (height && options.above - height >= 4) element.style.top = `${options.above - height}px`;
	}

	const dismiss = () => close(false);
	const onScroll = (event: Event) => {
		if (!event.composedPath().includes(element)) close(false);
	};
	// The right-click that opened the menu may have scrolled the grid to reveal the clicked cell;
	// that scroll event arrives with the next frame, so scrolls are only watched after it.
	let watching = false;
	const watch = () => {
		if (closed || watching) return;
		watching = true;
		doc.addEventListener('scroll', onScroll, true);
		ctx.root.addEventListener('scroll', onScroll, true);
	};
	const frame = win?.requestAnimationFrame?.(watch);
	if (frame === undefined) watch();
	win?.addEventListener('resize', dismiss);
	win?.addEventListener('blur', dismiss);
	disposeDismiss = () => {
		if (frame !== undefined) win?.cancelAnimationFrame?.(frame);
		doc.removeEventListener('scroll', onScroll, true);
		ctx.root.removeEventListener('scroll', onScroll, true);
		win?.removeEventListener('resize', dismiss);
		win?.removeEventListener('blur', dismiss);
	};
	openMenus.set(ctx, handle);
	return handle;
}
