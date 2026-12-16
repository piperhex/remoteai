/**
 * Where a `position: fixed` ribbon drop-down sits next to its trigger.
 *
 * The drop-down hangs below the trigger. When the room below is too short it flips above, if
 * there is more room there, and is capped to the side it took (it scrolls inside), so it never
 * slides up over its own trigger, which is what clamping `top` into the window did.
 */

/** The trigger box this reads (a `DOMRect` satisfies it). */
export interface PopupAnchorRect {
	readonly left: number;
	readonly top: number;
	readonly bottom: number;
}

export interface PopupPlacementInput {
	readonly anchor: PopupAnchorRect;
	/** The drop-down's natural size, measured without a height cap. */
	readonly width: number;
	readonly height: number;
	readonly viewportWidth: number;
	readonly viewportHeight: number;
	/** Space between the trigger and the drop-down (default 4). */
	readonly gap?: number;
	/** Space kept to the window edges (default 8). */
	readonly margin?: number;
}

export interface PopupPlacement {
	readonly left: number;
	readonly top: number;
	/** The height cap to apply, or `null` when the drop-down fits at its natural height. */
	readonly maxHeight: number | null;
	readonly side: 'below' | 'above';
}

/** Place a drop-down below its trigger, flipping above or capping its height to fit. */
export function placePopup(input: PopupPlacementInput): PopupPlacement {
	const gap = input.gap ?? 4;
	const margin = input.margin ?? 8;
	const below = Math.max(0, input.viewportHeight - input.anchor.bottom - gap - margin);
	const above = Math.max(0, input.anchor.top - gap - margin);
	const side = input.height > below && above > below ? 'above' : 'below';
	const room = side === 'above' ? above : below;
	const height = Math.min(input.height, room);
	const top = side === 'above' ? input.anchor.top - gap - height : input.anchor.bottom + gap;
	const left = Math.max(
		margin,
		Math.min(input.anchor.left, input.viewportWidth - input.width - margin),
	);
	return {
		left,
		top: Math.max(margin, top),
		maxHeight: height < input.height ? height : null,
		side,
	};
}

/**
 * Measure `popup`, place it next to `anchor` with {@link placePopup} and write the result as
 * inline `left`, `top` and `max-height` (with `overflow-y: auto` while capped). Returns the
 * placement for callers that correct for a containing block afterwards.
 */
export function placePopupAt(
	popup: HTMLElement,
	anchor: PopupAnchorRect,
	options: { gap?: number; margin?: number } = {},
): PopupPlacement | null {
	const view = popup.ownerDocument.defaultView;
	if (!view) return null;
	popup.style.removeProperty('max-height');
	if (popup.dataset['popupCapped'] !== undefined) {
		popup.style.removeProperty('overflow-y');
		delete popup.dataset['popupCapped'];
	}
	const { width, height } = popup.getBoundingClientRect();
	const placement = placePopup({
		anchor,
		width,
		height,
		viewportWidth: view.innerWidth,
		viewportHeight: view.innerHeight,
		...options,
	});
	if (placement.maxHeight !== null) {
		popup.style.maxHeight = `${placement.maxHeight}px`;
		if (view.getComputedStyle(popup).overflowY === 'visible') {
			popup.style.overflowY = 'auto';
			popup.dataset['popupCapped'] = '';
		}
	}
	popup.style.left = `${placement.left}px`;
	popup.style.top = `${placement.top}px`;
	return placement;
}
