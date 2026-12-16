/**
 * Plain-text helpers of the code pane: line starts, offsets and positions, the logical line a
 * continuation (` _`) belongs to, indentation, and the procedure a line falls in. All DOM-free.
 *
 * @module vba/editor/code-text
 */
import type { VbaProcedureEntry } from '../types';

/** Offsets where each line starts; `\r\n` and `\n` both end a line. */
export function lineStarts(text: string): number[] {
	const starts = [0];
	let at = text.indexOf('\n');
	while (at !== -1) {
		starts.push(at + 1);
		at = text.indexOf('\n', at + 1);
	}
	return starts;
}

/** 0-based line of `offset` (binary search over `starts`). */
export function lineOf(starts: readonly number[], offset: number): number {
	let low = 0;
	let high = starts.length - 1;
	while (low < high) {
		const mid = (low + high + 1) >> 1;
		if ((starts[mid] ?? 0) <= offset) low = mid;
		else high = mid - 1;
	}
	return low;
}

/** 1-based line and column of `offset`. */
export function positionOf(
	starts: readonly number[],
	offset: number,
): { line: number; column: number } {
	const line = lineOf(starts, offset);
	return { line: line + 1, column: offset - (starts[line] ?? 0) + 1 };
}

/** The offset of a 1-based line and column, clamped to the text. */
export function offsetOf(
	starts: readonly number[],
	text: string,
	line: number,
	column = 1,
): number {
	const index = Math.min(Math.max(0, Math.trunc(line) - 1), starts.length - 1);
	const start = starts[index] ?? 0;
	const end = index + 1 < starts.length ? (starts[index + 1] ?? text.length) - 1 : text.length;
	return Math.min(start + Math.max(0, Math.trunc(column) - 1), end);
}

/** The lines of `text` without their terminators (a trailing `\r` is dropped). */
export function splitLines(text: string): string[] {
	return text.split('\n').map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line));
}

/** True when `line` ends in VBA's line continuation (a space or tab, then `_`). */
export function continues(line: string): boolean {
	return /[ \t]_[ \t]*$/.test(line);
}

/** The first line of the logical line `index` belongs to (walks back over continuations). */
export function logicalStart(lines: readonly string[], index: number, limit = 64): number {
	let at = index;
	while (at > 0 && index - at < limit && continues(lines[at - 1] ?? '')) at--;
	return at;
}

/** The leading spaces and tabs of `line`. */
export function indentOf(line: string): string {
	return /^[ \t]*/.exec(line)?.[0] ?? '';
}

/** The procedure the 1-based `line` falls in: the last one starting at or before it, or null. */
export function procedureAt(
	procedures: readonly VbaProcedureEntry[],
	line: number,
): VbaProcedureEntry | null {
	let found: VbaProcedureEntry | null = null;
	for (const procedure of procedures)
		if (procedure.line <= line && (!found || procedure.line >= found.line)) found = procedure;
	return found;
}

/** The end (exclusive, within the line) of the word starting at `column` (0-based). */
export function wordEnd(line: string, column: number): number {
	let end = column;
	while (end < line.length && /[\p{L}\p{N}_]/u.test(line[end] ?? '')) end++;
	return Math.max(end, Math.min(column + 1, line.length));
}

export interface FindOptions {
	matchCase: boolean;
	wholeWord: boolean;
}

/** Start offsets of `query` in `text`, at most `limit` of them. */
export function findAll(
	text: string,
	query: string,
	options: FindOptions,
	limit = 10_000,
): number[] {
	if (!query) return [];
	const haystack = options.matchCase ? text : text.toLocaleLowerCase();
	const needle = options.matchCase ? query : query.toLocaleLowerCase();
	// Lower-casing can change a string's length (rare letters); then fall back to exact matching.
	const folded = haystack.length === text.length && needle.length === query.length;
	const source = folded ? haystack : text;
	const target = folded ? needle : query;
	const word = /[\p{L}\p{N}_]/u;
	const found: number[] = [];
	let at = source.indexOf(target);
	while (at !== -1 && found.length < limit) {
		const end = at + target.length;
		const whole =
			!options.wholeWord || (!word.test(text[at - 1] ?? '') && !word.test(text[end] ?? ''));
		if (whole) found.push(at);
		at = source.indexOf(target, at + Math.max(1, target.length));
	}
	return found;
}
