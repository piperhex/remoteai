/**
 * The code pane's undo history: each edit is a replacement (offset, removed text, inserted text)
 * with the selection before and after it. Typing runs merge into one step, like an editor's undo;
 * the depth is bounded. DOM-free.
 *
 * @module vba/editor/code-history
 */

export interface CodeEdit {
	at: number;
	removed: string;
	inserted: string;
	/** Selection before the edit. */
	before: readonly [number, number];
	/** Selection after the edit. */
	after: readonly [number, number];
}

/** How long a pause ends a typing run, in milliseconds. */
const MERGE_WINDOW = 1000;

/** The edit that turns `previous` into `next`: their common prefix and suffix left out. */
export function diffText(
	previous: string,
	next: string,
	before: readonly [number, number],
	after: readonly [number, number],
): CodeEdit | null {
	if (previous === next) return null;
	const shortest = Math.min(previous.length, next.length);
	let start = 0;
	while (start < shortest && previous.charCodeAt(start) === next.charCodeAt(start)) start++;
	let tail = 0;
	while (
		tail < shortest - start &&
		previous.charCodeAt(previous.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail)
	)
		tail++;
	return {
		at: start,
		removed: previous.slice(start, previous.length - tail),
		inserted: next.slice(start, next.length - tail),
		before,
		after,
	};
}

/** Apply `edit` (or its inverse) to `text`. */
export function applyEdit(text: string, edit: CodeEdit, inverse = false): string {
	const [remove, insert] = inverse ? [edit.inserted, edit.removed] : [edit.removed, edit.inserted];
	return text.slice(0, edit.at) + insert + text.slice(edit.at + remove.length);
}

export class CodeHistory {
	private readonly done: CodeEdit[] = [];
	private readonly undone: CodeEdit[] = [];
	private lastTime = 0;
	private sealed = true;

	constructor(
		private readonly depth = 100,
		private readonly now: () => number = () => Date.now(),
	) {}

	get canUndo(): boolean {
		return this.done.length > 0;
	}
	get canRedo(): boolean {
		return this.undone.length > 0;
	}

	/** Record an edit; `typing` lets it merge with the typing run before it. */
	push(edit: CodeEdit, typing = false): void {
		this.undone.length = 0;
		const time = this.now();
		const last = this.done.at(-1);
		if (
			typing &&
			!this.sealed &&
			last &&
			time - this.lastTime < MERGE_WINDOW &&
			mergeable(last, edit)
		)
			this.done[this.done.length - 1] = {
				at: last.at,
				removed: last.removed,
				inserted: last.inserted + edit.inserted,
				before: last.before,
				after: edit.after,
			};
		else {
			this.done.push(edit);
			if (this.done.length > this.depth) this.done.shift();
		}
		this.lastTime = time;
		this.sealed = !typing || /\n/.test(edit.inserted);
	}

	/** End the current typing run (the caret moved, the pane lost focus). */
	seal(): void {
		this.sealed = true;
	}

	/** The edit to reverse, moved to the redo stack. */
	undo(): CodeEdit | null {
		const edit = this.done.pop() ?? null;
		if (edit) this.undone.push(edit);
		this.sealed = true;
		return edit;
	}

	/** The edit to reapply, moved back to the undo stack. */
	redo(): CodeEdit | null {
		const edit = this.undone.pop() ?? null;
		if (edit) this.done.push(edit);
		this.sealed = true;
		return edit;
	}

	clear(): void {
		this.done.length = 0;
		this.undone.length = 0;
		this.sealed = true;
	}
}

/** A plain insertion right after the previous plain insertion, within one line. */
function mergeable(last: CodeEdit, edit: CodeEdit): boolean {
	return (
		!last.removed &&
		!edit.removed &&
		edit.at === last.at + last.inserted.length &&
		!/\n/.test(last.inserted)
	);
}
