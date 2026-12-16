/**
 * The code pane's text model: the text (with `\n` line ends), its lines and where each starts, kept
 * up to date edit by edit. An edit touches only the lines it changes, and finding what a browser
 * input changed looks only around the selection, so a keystroke costs the same in a 50-line module
 * and a 100,000-line one. The source's own line ends (`\r\n`) come back from `value`, which is
 * built once per change and only when asked for. DOM-free.
 *
 * @module vba/editor/code-buffer
 */
import type { CodeEdit } from './code-history';
import { lineOf, lineStarts, splitLines } from './code-text';

/** How far either side of an edit the cheap diff checks that the text is otherwise unchanged. */
const PROBE = 64;

export class CodeBuffer {
	text = '';
	lines: string[] = [''];
	starts: number[] = [0];
	private crlf = false;
	private source: string | null = '';

	/** Replace everything; true when the text changed. */
	load(source: string): boolean {
		if (source === this.source) return false;
		const raw = String(source ?? '');
		const text = raw.replace(/\r\n?/g, '\n');
		this.crlf = raw.includes('\r\n');
		this.source = raw;
		if (text === this.text) return false;
		this.text = text;
		this.lines = splitLines(text);
		this.starts = lineStarts(text);
		return true;
	}

	/** The text with the line ends it was loaded with (built once per change, when asked). */
	get value(): string {
		this.source ??= this.crlf ? this.text.replace(/\n/g, '\r\n') : this.text;
		return this.source;
	}

	/**
	 * Apply an edit that turned the text into `next` (`next` is optional: the buffer builds it):
	 * only the lines from the edit's first to its last are re-split, and later line starts shift.
	 */
	apply(edit: Pick<CodeEdit, 'at' | 'removed' | 'inserted'>, next?: string): void {
		const { at, removed, inserted } = edit;
		const first = lineOf(this.starts, at);
		const last = lineOf(this.starts, at + removed.length);
		const lineStart = this.starts[first] ?? 0;
		const nextLineStart = this.starts[last + 1];
		this.text = next ?? this.text.slice(0, at) + inserted + this.text.slice(at + removed.length);
		const delta = inserted.length - removed.length;
		const end = nextLineStart === undefined ? this.text.length : nextLineStart + delta - 1;
		const changed = this.text.slice(lineStart, end).split('\n');
		if (changed.length === last - first + 1) {
			// The common case (typing within lines): rewrite those lines, shift the later starts.
			let offset = lineStart;
			for (let index = 0; index < changed.length; index++) {
				const line = changed[index]!;
				this.lines[first + index] = line;
				this.starts[first + index] = offset;
				offset += line.length + 1;
			}
			if (delta)
				for (let index = last + 1; index < this.starts.length; index++)
					this.starts[index] = this.starts[index]! + delta;
		} else {
			const starts: number[] = [];
			let offset = lineStart;
			for (const line of changed) {
				starts.push(offset);
				offset += line.length + 1;
			}
			// `concat`, not a spread into `splice`: a module may have more lines than a call takes
			// arguments.
			this.lines = this.lines.slice(0, first).concat(changed, this.lines.slice(last + 1));
			const tail = this.starts.slice(last + 1);
			for (let index = 0; index < tail.length; index++) tail[index] = tail[index]! + delta;
			this.starts = this.starts.slice(0, first).concat(starts, tail);
		}
		this.source = null;
	}
}

/**
 * What a browser input changed, found near the selection instead of by comparing whole texts: the
 * text before the earlier selection start is taken as unchanged, and so is the text after the later
 * selection end (shifted by the length change). A probe either side confirms it; when the guess
 * does not hold, the whole texts are compared.
 */
export function inputEdit(
	previous: string,
	next: string,
	before: readonly [number, number],
	after: readonly [number, number],
): CodeEdit | null {
	const delta = next.length - previous.length;
	let start = Math.max(0, Math.min(before[0], after[0], previous.length, next.length));
	let tailNext = Math.min(next.length, Math.max(before[1] + delta, after[1], start));
	let tailPrevious = tailNext - delta;
	const consistent =
		tailPrevious >= start &&
		tailPrevious <= previous.length &&
		previous.slice(Math.max(0, start - PROBE), start) ===
			next.slice(Math.max(0, start - PROBE), start) &&
		previous.slice(tailPrevious, tailPrevious + PROBE) === next.slice(tailNext, tailNext + PROBE);
	if (!consistent) {
		start = 0;
		tailNext = next.length;
		tailPrevious = previous.length;
	}
	// Narrow the changed span from both sides.
	while (
		start < tailPrevious &&
		start < tailNext &&
		previous.charCodeAt(start) === next.charCodeAt(start)
	)
		start++;
	while (
		tailPrevious > start &&
		tailNext > start &&
		previous.charCodeAt(tailPrevious - 1) === next.charCodeAt(tailNext - 1)
	) {
		tailPrevious--;
		tailNext--;
	}
	if (start === tailPrevious && start === tailNext) return null;
	return {
		at: start,
		removed: previous.slice(start, tailPrevious),
		inserted: next.slice(start, tailNext),
		before,
		after,
	};
}
