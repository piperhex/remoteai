/**
 * The code pane's view: the gutter of line numbers and the code area, a textarea over the drawn
 * lines (with a run of digits that measures the column width).
 *
 * @module vba/editor/code-view
 */
import { html, type TemplateResult } from 'lit';

export interface CodeViewInput {
	numbers: readonly TemplateResult[];
	lines: readonly TemplateResult[];
	scrollTop: number;
	scrollLeft: number;
	label: string;
	readOnly: boolean;
	on: {
		input(event: InputEvent): void;
		beforeInput(event: InputEvent): void;
		/** A composition (an input method) started or ended. */
		compose(event: CompositionEvent): void;
		keydown(event: KeyboardEvent): void;
		scroll(): void;
		/** The caret may have moved (a key released, a pointer released). */
		moved(): void;
		/** A pause in typing: the next typed text starts a new undo step. */
		seal(): void;
	};
}

export function renderCodeView(input: CodeViewInput): TemplateResult {
	const { on } = input;
	const scroll = `translate(${-input.scrollLeft}px, ${-input.scrollTop}px)`;
	return html`<div class="view"
		><div class="gutter" aria-hidden="true"
			><div class="gutter-layer" style="transform: translateY(${-input.scrollTop}px)"
				>${input.numbers}</div
			></div
		><div class="code"
			><div class="overlay" aria-hidden="true"
				><span class="measure">${'0'.repeat(64)}</span
				><div class="layer" style="transform: ${scroll}">${input.lines}</div></div
			><textarea
				wrap="off"
				spellcheck="false"
				autocapitalize="off"
				autocomplete="off"
				aria-label=${input.label}
				aria-describedby="hint"
				?readonly=${input.readOnly}
				@input=${on.input}
				@beforeinput=${on.beforeInput}
				@compositionstart=${on.compose}
				@compositionend=${on.compose}
				@keydown=${on.keydown}
				@scroll=${on.scroll}
				@keyup=${on.moved}
				@pointerup=${() => {
					on.seal();
					on.moved();
				}}
				@blur=${on.seal}
			></textarea></div
	></div>`;
}
