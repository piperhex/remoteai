/**
 * The Immediate window: Debug.Print output streamed from the host, and an input line whose
 * statements (`?expr`, `x = 1`) the host evaluates. The log is a list of line elements appended as
 * output arrives (a screen reader hears only the new lines), at most {@link IMMEDIATE_LINES} of
 * them, each cut at {@link IMMEDIATE_LINE_LENGTH} characters. Up and Down in the input recall
 * earlier statements.
 *
 * @module vba/editor/editor-immediate
 */
import { html, nothing } from 'lit';
import type { VbaTranslate } from '../strings/index';

/** How many lines the Immediate window keeps, as the VBA editor does. */
export const IMMEDIATE_LINES = 200;
/** Longer output lines are cut here (with an ellipsis). */
export const IMMEDIATE_LINE_LENGTH = 1024;

const clip = (line: string) =>
	line.length > IMMEDIATE_LINE_LENGTH ? `${line.slice(0, IMMEDIATE_LINE_LENGTH)}…` : line;

export class ImmediateLog {
	/** The lines shown, oldest first (kept here too, so output before the first render is not lost). */
	private kept: { text: string; echo: boolean }[] = [];
	private recalled: string[] = [];
	private recall = -1;

	constructor(private readonly root: () => ParentNode | null) {}

	get lines(): readonly string[] {
		return this.kept.map((line) => line.text);
	}

	private get log(): HTMLElement | null {
		return this.root()?.querySelector<HTMLElement>('.immediate-log') ?? null;
	}

	/** Add output (or an echoed statement) at the end. */
	append(text: string, echo = false): void {
		const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
		if (lines.length > 1 && lines.at(-1) === '') lines.pop();
		const added = lines.slice(-IMMEDIATE_LINES).map((line) => ({ text: clip(line), echo }));
		this.kept.push(...added);
		const dropped = Math.max(0, this.kept.length - IMMEDIATE_LINES);
		this.kept.splice(0, dropped);
		const log = this.log;
		if (!log) return;
		if (log.childElementCount !== this.kept.length - added.length + dropped) return this.sync();
		for (let index = 0; index < dropped; index++) log.firstElementChild?.remove();
		log.append(...added.map((line) => this.node(line)));
		log.scrollTop = log.scrollHeight;
	}

	clear(): void {
		this.kept = [];
		this.log?.replaceChildren();
	}

	/** Draw the kept lines into a log element that was (re)created. */
	sync(): void {
		const log = this.log;
		if (!log || log.childElementCount === this.kept.length) return;
		log.replaceChildren(...this.kept.map((line) => this.node(line)));
		log.scrollTop = log.scrollHeight;
	}

	private node(line: { text: string; echo: boolean }): HTMLElement {
		const node = document.createElement('div');
		node.className = line.echo ? 'line echo' : 'line';
		node.textContent = line.text;
		return node;
	}

	/** The input line's keys: Enter sends a statement; Up and Down recall earlier ones. */
	onKey(event: KeyboardEvent, send: (text: string) => void): void {
		const input = event.target as HTMLInputElement;
		if (event.isComposing) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			const text = input.value;
			if (!text.trim() || input.readOnly) return;
			this.recalled.push(text);
			this.recall = -1;
			input.value = '';
			this.append(text, true);
			send(text);
		} else if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && this.recalled.length) {
			event.preventDefault();
			const last = this.recalled.length - 1;
			if (event.key === 'ArrowUp')
				this.recall = this.recall < 0 ? last : Math.max(0, this.recall - 1);
			else this.recall = this.recall < 0 || this.recall >= last ? -1 : this.recall + 1;
			input.value = this.recall < 0 ? '' : (this.recalled[this.recall] ?? '');
		}
	}
}

/** The Immediate panel's content: the log and the input line (read-only with a reason). */
export function renderImmediate(
	t: VbaTranslate,
	disabledReason: string,
	onKey: (event: KeyboardEvent) => void,
) {
	return html`<div
			class="immediate-log"
			role="log"
			aria-live="polite"
			aria-labelledby="tab-immediate"
			tabindex="0"
		></div
		><div class="immediate-input"
			><span class="prompt" aria-hidden="true">&gt;</span
			><input
				type="text"
				autocomplete="off"
				spellcheck="false"
				aria-label=${t('immediateInput')}
				aria-describedby=${disabledReason ? 'immediate-reason' : nothing}
				placeholder=${disabledReason ? nothing : t('immediatePlaceholder')}
				?readonly=${!!disabledReason}
				aria-disabled=${disabledReason ? 'true' : nothing}
				@keydown=${onKey}
			/>${
				disabledReason
					? html`<span id="immediate-reason" class="reason">${disabledReason}</span>`
					: nothing
			}</div
		>`;
}
