/**
 * The editor's splitters: between the side panel and the code, and between the code and the bottom
 * panel. Each is a focusable WAI-ARIA window splitter (`role="separator"` with its value in
 * pixels): drag it, or use the arrow keys (Shift for bigger steps), Home and End.
 *
 * @module vba/editor/editor-splitters
 */
import { html, type TemplateResult } from 'lit';

export interface SplitterInput {
	/** `vertical` sits between side-by-side panels and moves left and right. */
	orientation: 'vertical' | 'horizontal';
	value: number;
	min: number;
	max: number;
	label: string;
	/** The id of the panel it sizes. */
	controls: string;
	/** True when dragging right (vertical) or down (horizontal) makes the panel smaller. */
	inverted?: boolean;
	change(value: number): void;
}

const STEP = 16;
const BIG_STEP = 64;

export const clampSize = (value: number, min: number, max: number) =>
	Math.round(Math.min(Math.max(value, min), Math.max(min, max)));

/** The new size for a key, or null when the key does not move the splitter. */
export function splitterKey(input: SplitterInput, event: KeyboardEvent): number | null {
	const step = event.shiftKey ? BIG_STEP : STEP;
	const grow = input.inverted ? -step : step;
	const keys: Record<string, number> =
		input.orientation === 'vertical'
			? { ArrowRight: grow, ArrowLeft: -grow }
			: { ArrowDown: grow, ArrowUp: -grow };
	if (event.key === 'Home') return input.min;
	if (event.key === 'End') return input.max;
	const delta = keys[event.key];
	return delta === undefined ? null : clampSize(input.value + delta, input.min, input.max);
}

export function renderSplitter(input: SplitterInput): TemplateResult {
	const onKey = (event: KeyboardEvent) => {
		const next = splitterKey(input, event);
		if (next === null) return;
		event.preventDefault();
		input.change(next);
	};
	const onDown = (event: PointerEvent) => {
		if (event.button !== 0) return;
		const handle = event.currentTarget as HTMLElement;
		event.preventDefault();
		handle.focus();
		handle.setPointerCapture?.(event.pointerId);
		const start = input.orientation === 'vertical' ? event.clientX : event.clientY;
		const from = input.value;
		const move = (moved: PointerEvent) => {
			const at = input.orientation === 'vertical' ? moved.clientX : moved.clientY;
			const delta = input.inverted ? start - at : at - start;
			input.change(clampSize(from + delta, input.min, input.max));
		};
		const up = () => {
			handle.removeEventListener('pointermove', move);
			handle.removeEventListener('pointerup', up);
			handle.removeEventListener('pointercancel', up);
		};
		handle.addEventListener('pointermove', move);
		handle.addEventListener('pointerup', up);
		handle.addEventListener('pointercancel', up);
	};
	return html`<div
		class=${`splitter ${input.orientation}`}
		role="separator"
		tabindex="0"
		aria-orientation=${input.orientation}
		aria-label=${input.label}
		aria-controls=${input.controls}
		aria-valuenow=${input.value}
		aria-valuemin=${input.min}
		aria-valuemax=${input.max}
		@keydown=${onKey}
		@pointerdown=${onDown}
	></div>`;
}
