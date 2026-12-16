export type VbaProductCommand = 'macros' | 'editor' | 'security';
export const VBA_PRODUCT_COMMAND = 'office-vba-command';

/** Sends a command from a product's ribbon to its document session. */
export function requestVbaCommand(element: EventTarget, command: VbaProductCommand): void {
	element.dispatchEvent(
		new CustomEvent(VBA_PRODUCT_COMMAND, { detail: command, bubbles: true, composed: true }),
	);
}
