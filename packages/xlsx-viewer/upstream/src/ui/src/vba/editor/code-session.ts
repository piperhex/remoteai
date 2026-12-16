/**
 * The code pane's editing: its text buffer and undo history, and how an edit reaches both and the
 * textarea. Every edit (typing, a pane command, undo, redo) writes only the changed range into the
 * textarea and updates only the changed lines of the buffer.
 *
 * @module vba/editor/code-session
 */
import { CodeBuffer, inputEdit } from './code-buffer';
import { CodeHistory, type CodeEdit } from './code-history';

/** The code pane's change event: `{ source }` after each edit. */
export const VBA_CODE_CHANGE_EVENT = 'office-vba-code-change';

/** Timings of the last edit, for performance checks: what a keystroke cost. */
export interface VbaCodePaneMetrics {
	/** Milliseconds from the input event to the redrawn lines. */
	inputMs: number;
	/** Milliseconds the host highlighter took for the last window (0 when cached). */
	highlightMs: number;
	/** Lines the last highlighter call covered. */
	highlightLines: number;
}

/** What the session needs from the pane. */
export interface CodeSessionHost {
	readonly area: HTMLTextAreaElement | null;
	readonly readOnly: boolean;
	/** Called after every edit. */
	changed(history?: CodeHistoryStep): void;
}

export interface CodeHistoryStep {
	readonly token: object;
	readonly undo: boolean;
}

/** The text and selection a composition (an input method) started from. */
interface Composition {
	text: string;
	before: readonly [number, number];
	token: object;
}

/** Whether `text` is one character (code point): a typed letter, or an emoji typed as one. */
export function oneCharacter(text: string): boolean {
	return text.length === 1 || (text.length === 2 && (text.codePointAt(0) ?? 0) > 0xffff);
}

export class CodeSession {
	readonly buffer = new CodeBuffer();
	readonly history = new CodeHistory();
	private readonly tokens = new WeakMap<CodeEdit, object>();
	private composing: Composition | null = null;

	constructor(private readonly host: CodeSessionHost) {}

	/** A new text: no history and no composition in progress. */
	reset(): void {
		this.history.clear();
		this.composing = null;
	}

	/** Replace `start`..`end` with `insert` as one undo step and select `select` after it. */
	replace(start: number, end: number, insert: string, select?: readonly [number, number]): void {
		const area = this.host.area;
		if (!area || this.host.readOnly) return;
		const removed = this.buffer.text.slice(start, end);
		if (!removed && !insert) return;
		const edit: CodeEdit = {
			at: start,
			removed,
			inserted: insert,
			before: [area.selectionStart, area.selectionEnd],
			after: select ?? [start + insert.length, start + insert.length],
		};
		this.write(edit);
		this.history.push(edit, false);
		this.changed(edit);
	}

	private changed(edit: CodeEdit, undo = false): void {
		// Only a deletion can remove procedure metadata. Its token lives
		// exactly as long as the history entry, including across redo.
		if (!edit.removed && !this.composing) return this.host.changed();
		const token = this.composing?.token ?? this.tokens.get(edit) ?? {};
		this.tokens.set(edit, token);
		this.host.changed({ token, undo });
	}

	undo(): void {
		if (!this.host.area || this.host.readOnly) return;
		this.travel(this.history.undo(), true);
	}
	redo(): void {
		if (!this.host.area || this.host.readOnly) return;
		this.travel(this.history.redo(), false);
	}

	private travel(edit: CodeEdit | null, back: boolean): void {
		if (!edit || !this.host.area || this.host.readOnly) return;
		this.write({
			at: edit.at,
			removed: back ? edit.inserted : edit.removed,
			inserted: back ? edit.removed : edit.inserted,
			before: edit.after,
			after: back ? edit.before : edit.after,
		});
		this.changed(edit, back);
	}

	/** Apply an edit to the textarea (only the changed range) and to the buffer. */
	private write(edit: CodeEdit): void {
		const area = this.host.area;
		if (!area) return;
		const top = area.scrollTop;
		area.setRangeText(edit.inserted, edit.at, edit.at + edit.removed.length);
		area.scrollTop = top;
		area.setSelectionRange(edit.after[0], edit.after[1]);
		this.buffer.apply(edit);
		// A composition records only what it typed itself.
		if (this.composing) this.composing = { text: this.buffer.text, before: edit.after, token: {} };
	}

	/**
	 * The textarea's own input (typing, paste, cut, drop) from the selection `before`: one undo
	 * step, found near the caret. While a composition runs its stages only update the buffer; the
	 * composition becomes one step when it ends. False when nothing changed.
	 */
	input(event: InputEvent, before: readonly [number, number]): boolean {
		const edit = this.take(before);
		if (!edit) return false;
		if (!this.composing)
			this.history.push(edit, event.inputType === 'insertText' && oneCharacter(edit.inserted));
		this.changed(edit);
		return true;
	}

	/**
	 * A composition starts or ends. Its stages (k, ka, kan, then the committed text) are one undo
	 * step from the selection it started at, so undo never leaves a stage that was not committed.
	 */
	compose(event: CompositionEvent, before: readonly [number, number]): void {
		const area = this.host.area;
		if (!area) return;
		if (event.type === 'compositionstart') {
			this.history.seal();
			this.composing = {
				text: this.buffer.text,
				before: [area.selectionStart, area.selectionEnd],
				token: {},
			};
			return;
		}
		const start = this.composing;
		this.composing = null;
		if (!start) return;
		// Browsers send the last stage's input before or after compositionend: take it now, and a
		// later input event finds nothing left to do.
		if (this.take(before)) this.host.changed({ token: start.token, undo: false });
		const after: [number, number] = [area.selectionStart, area.selectionEnd];
		const edit = inputEdit(start.text, this.buffer.text, start.before, after);
		if (edit) {
			this.tokens.set(edit, start.token);
			this.history.push(edit, false);
		}
	}

	/** Bring the buffer up to the textarea's text; the edit, or null when nothing changed. */
	private take(before: readonly [number, number]): CodeEdit | null {
		const area = this.host.area;
		if (!area) return null;
		const next = area.value;
		const after: [number, number] = [area.selectionStart, area.selectionEnd];
		const edit = inputEdit(this.buffer.text, next, before, after);
		if (edit) this.buffer.apply(edit, next);
		return edit;
	}
}
