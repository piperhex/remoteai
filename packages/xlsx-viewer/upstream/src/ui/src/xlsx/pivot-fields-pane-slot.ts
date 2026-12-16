import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { modalActiveElement } from '../dialog/focus';
import { selectedPivot } from './commands/pivot-availability';
import type { createPivotFieldsPane } from './pivot-fields-pane';

interface Slot {
	element: HTMLElement;
	toggle(opener: Element | null): Promise<void>;
}
const slots = new WeakMap<EditorContext, Slot>();

export function pivotFieldsPaneOpen(ctx: EditorContext): boolean {
	return slots.get(ctx)?.element.hidden === false;
}

export async function togglePivotFieldsPane(ctx: EditorContext, opener?: Element): Promise<void> {
	await slots.get(ctx)?.toggle(opener ?? modalActiveElement(ctx.root));
}

/**
 * The PivotTable Fields pane, loaded on first use. As in Excel it opens when the active cell
 * enters a PivotTable and closes when it leaves, until the user closes it (the X, or Field List
 * again); Field List brings the automatic behaviour back.
 */
export function createPivotFieldsPaneSlot(ctx: EditorContext) {
	const element = ctx.host.ownerDocument.createElement('aside');
	element.className = 'xve-pivot-pane';
	element.hidden = true;
	element.tabIndex = -1;
	let pane: ReturnType<typeof createPivotFieldsPane> | undefined;
	let loading: Promise<void> | undefined;
	let automatic = true;

	const load = () =>
		(loading ??= import('./pivot-fields-pane')
			.then(({ createPivotFieldsPane }) => {
				if (!pane && !element.isConnected) {
					// Not mounted (yet): a later call loads again instead of reusing this result.
					loading = undefined;
					return;
				}
				pane ??= createPivotFieldsPane(ctx, element);
				pane.onDismiss(() => {
					automatic = false;
					hide(true);
				});
			})
			.catch((error: unknown) => {
				loading = undefined;
				throw error;
			}));
	const hide = (restoreFocus: boolean) => {
		if (element.hidden) return;
		// Focus inside the pane must not fall to the page when the pane goes away.
		const focused = element.contains(ctx.root.activeElement);
		element.hidden = true;
		ctx.requestRender();
		if (restoreFocus) pane?.restoreFocus();
		else if (focused) ctx.grid()?.focus();
	};
	const show = async (opener: Element | null) => {
		await load();
		const selected = selectedPivot(ctx);
		if (!pane || !selected) return;
		element.hidden = false;
		if (opener) pane.focus(opener);
		else pane.refresh();
		ctx.requestRender();
	};

	slots.set(ctx, {
		element,
		async toggle(opener) {
			if (!element.hidden) {
				automatic = false;
				return hide(true);
			}
			automatic = true;
			await show(opener);
		},
	});
	return {
		element,
		refresh() {
			const selected = selectedPivot(ctx);
			if (!selected) return hide(false);
			if (element.hidden) {
				if (automatic) show(null).catch(() => {});
			} else {
				pane?.refresh();
			}
		},
	};
}
