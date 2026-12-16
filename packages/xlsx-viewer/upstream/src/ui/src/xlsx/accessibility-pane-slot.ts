import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { modalActiveElement } from '../dialog/focus';
import type { createAccessibilityPane } from './accessibility-pane';

const panes = new WeakMap<
	EditorContext,
	{ element: HTMLElement; toggle(opener: Element | null): Promise<void> }
>();

export function accessibilityPaneOpen(ctx: EditorContext): boolean {
	return panes.get(ctx)?.element.hidden === false;
}

export async function toggleAccessibilityPane(ctx: EditorContext, opener?: Element): Promise<void> {
	await panes.get(ctx)?.toggle(opener ?? modalActiveElement(ctx.root));
}

/** The Accessibility pane's host element; its content loads on first use. */
export function createAccessibilityPaneSlot(ctx: EditorContext) {
	const element = ctx.host.ownerDocument.createElement('aside');
	element.className = 'xve-selection-pane xve-a11y-pane';
	element.hidden = true;
	element.tabIndex = -1;
	let pane: ReturnType<typeof createAccessibilityPane> | undefined;
	let pending = false;
	panes.set(ctx, {
		element,
		async toggle(opener) {
			if (pending) return;
			if (!pane) {
				pending = true;
				try {
					const { createAccessibilityPane } = await import('./accessibility-pane');
					if (!element.isConnected) return;
					pane = createAccessibilityPane(ctx, element);
				} finally {
					pending = false;
				}
			}
			pane?.toggle(opener);
		},
	});
	return { element, refresh: () => pane?.refresh() };
}
