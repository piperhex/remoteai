/**
 * The code pane's keyboard edits as pure functions: Tab and Shift+Tab indentation, Enter with the
 * line's indentation carried over. Each returns the replacement to make and the selection after it.
 *
 * @module vba/editor/code-edits
 */
import { indentOf, lineOf } from './code-text';

export interface CodeReplacement {
	start: number;
	end: number;
	insert: string;
	select: readonly [number, number];
}

/** The VBA editor's default tab width. */
export const TAB_WIDTH = 4;

/** Tab: spaces to the next tab stop at a caret, or one level more on every selected line. */
export function indent(
	text: string,
	starts: readonly number[],
	from: number,
	to: number,
): CodeReplacement {
	const first = lineOf(starts, from);
	const last = lineOf(starts, Math.max(from, to - (to > from ? 1 : 0)));
	const wholeLine = to - from >= lineLength(text, starts, first) && to > from;
	if (first === last && !wholeLine) {
		const column = from - (starts[first] ?? 0);
		const pad = ' '.repeat(TAB_WIDTH - (column % TAB_WIDTH));
		return { start: from, end: to, insert: pad, select: [from + pad.length, from + pad.length] };
	}
	return shiftLines(text, starts, first, last, 1);
}

/** Shift+Tab: one level less on every line the selection touches. */
export function outdent(
	text: string,
	starts: readonly number[],
	from: number,
	to: number,
): CodeReplacement {
	const first = lineOf(starts, from);
	const last = lineOf(starts, Math.max(from, to - (to > from ? 1 : 0)));
	return shiftLines(text, starts, first, last, -1);
}

function lineLength(text: string, starts: readonly number[], line: number): number {
	const start = starts[line] ?? 0;
	const end = line + 1 < starts.length ? (starts[line + 1] ?? text.length) - 1 : text.length;
	return end - start;
}

function shiftLines(
	text: string,
	starts: readonly number[],
	first: number,
	last: number,
	direction: 1 | -1,
): CodeReplacement {
	const start = starts[first] ?? 0;
	const end = last + 1 < starts.length ? (starts[last + 1] ?? text.length) - 1 : text.length;
	const lines = text.slice(start, end).split('\n');
	const shifted = lines.map((line) => {
		if (direction > 0) return line.trim() ? ' '.repeat(TAB_WIDTH) + line : line;
		const lead = indentOf(line);
		let drop = 0;
		let width = 0;
		while (drop < lead.length && width < TAB_WIDTH) {
			width += lead[drop] === '\t' ? TAB_WIDTH : 1;
			drop++;
		}
		return line.slice(drop);
	});
	const insert = shifted.join('\n');
	return { start, end, insert, select: [start, start + insert.length] };
}

/** Enter: a line break followed by the current line's indentation. */
export function newline(
	text: string,
	starts: readonly number[],
	from: number,
	to: number,
): CodeReplacement {
	const line = lineOf(starts, from);
	const lead = indentOf(text.slice(starts[line] ?? 0, from));
	const insert = `\n${lead}`;
	return { start: from, end: to, insert, select: [from + insert.length, from + insert.length] };
}
