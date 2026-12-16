/**
 * An inline gallery strip that a narrow ribbon caps (`--office-ribbon-strip-max`) clips its last
 * tiles. Office shows fewer tiles there, with the rest behind More, so a clipped tile is hidden
 * (`data-strip-clipped`, `visibility: hidden`): it leaves the tab order and the accessibility
 * tree and no longer sits, invisible but hit-testable, past the end of its ribbon group.
 * Visibility does not change layout, so marking tiles never resizes the strip again.
 */
export const STRIP_CLIPPED_ATTRIBUTE = 'data-strip-clipped';

/** Mark the tiles of `strip` that reach past either inline edge of its box. */
export function markClippedTiles(strip: HTMLElement): void {
	const box = strip.getBoundingClientRect();
	for (const tile of strip.querySelectorAll<HTMLElement>(':scope > .tile')) {
		const rect = tile.getBoundingClientRect();
		const clipped = box.width > 0 && (rect.right > box.right + 0.5 || rect.left < box.left - 0.5);
		tile.toggleAttribute(STRIP_CLIPPED_ATTRIBUTE, clipped);
	}
}

/** Keeps one strip's clipped tiles marked as the strip resizes; `observe` follows a new strip. */
export class StripFit {
	#strip: HTMLElement | null = null;
	#observer: ResizeObserver | undefined;

	observe(strip: HTMLElement | null): void {
		if (strip !== this.#strip) {
			this.disconnect();
			this.#strip = strip;
			if (strip && typeof ResizeObserver === 'function') {
				this.#observer = new ResizeObserver(() => markClippedTiles(strip));
				this.#observer.observe(strip);
			}
		}
		if (strip) markClippedTiles(strip);
	}

	disconnect(): void {
		this.#observer?.disconnect();
		this.#observer = undefined;
		this.#strip = null;
	}
}
