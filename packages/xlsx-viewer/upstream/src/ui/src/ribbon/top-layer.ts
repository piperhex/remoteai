/**
 * Helpers for the products' ribbon popovers, which place themselves with viewport coordinates
 * (`position: fixed` and the anchor's client rectangle).
 */

import { placePopup } from './popup-placement';

/**
 * Lifts `pop` into the top layer where the browser supports popovers, so its fixed coordinates
 * are the viewport's even when a host ancestor has a transform, filter or layout containment that
 * would otherwise become its containing block and offset it. Call after `pop` is connected and
 * before measuring it. Browsers without popovers keep the plain fixed element.
 */
export function showInTopLayer(pop: HTMLElement): void {
	if (typeof pop.showPopover !== 'function') return;
	pop.popover = 'manual';
	pop.showPopover();
}

/** Takes `pop` out of the top layer (if it is there) before it is removed. */
export function hideFromTopLayer(pop: HTMLElement): void {
	if (pop.matches?.(':popover-open')) pop.hidePopover();
}

/** Scrolls `item` to the middle of `list` without moving any scrollable ancestor of the list. */
export function centreInList(list: HTMLElement, item: HTMLElement): void {
	list.scrollTop = Math.max(0, item.offsetTop - (list.clientHeight - item.offsetHeight) / 2);
}

/** Space kept between a placed popover and the window edges, and between it and its anchor. */
const EDGE = 8;
const GAP = 2;

/**
 * Places `pop` (connected, `position: fixed`) under the anchor rectangle `box`, or above it when
 * the window has more room there, and caps its height to the room on that side so a tall list or
 * gallery scrolls instead of running off the window. Horizontally it starts at the anchor's left
 * edge (`end`: ends at its right edge) and is kept on screen.
 */
export function placePopover(
	pop: HTMLElement,
	box: DOMRect,
	align: 'start' | 'end' = 'start',
): void {
	const view = pop.ownerDocument.defaultView;
	// Measure at the stylesheet's own cap, so a popover placed before can grow again.
	pop.style.maxHeight = '';
	const width = pop.offsetWidth;
	const height = pop.offsetHeight;
	const placement = placePopup({
		anchor: {
			left: align === 'end' ? box.right - width : box.left,
			top: box.top,
			bottom: box.bottom,
		},
		width,
		height,
		viewportWidth: view?.innerWidth ?? 1024,
		viewportHeight: view?.innerHeight ?? 768,
		gap: GAP,
		margin: EDGE,
	});
	if (placement.maxHeight !== null) {
		const room = placement.maxHeight;
		pop.style.maxHeight = `${room}px`;
		// `max-height` leaves out padding and borders unless the box is sized as `border-box`.
		const excess = pop.offsetHeight - room;
		if (excess > 0) pop.style.maxHeight = `${Math.max(0, room - excess)}px`;
		if (view?.getComputedStyle(pop).overflowY === 'visible') pop.style.overflowY = 'auto';
	}
	pop.style.top = `${placement.top}px`;
	pop.style.left = `${placement.left}px`;
}
