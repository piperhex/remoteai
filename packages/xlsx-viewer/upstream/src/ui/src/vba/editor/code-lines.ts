/**
 * The code pane's overlay: which lines are drawn (the visible ones and a margin either side) and
 * their templates (line numbers, highlighted segments, squiggles, find marks).
 *
 * @module vba/editor/code-lines
 */
import { html, type TemplateResult } from 'lit';
import type { VbaDiagnosticEntry, VbaHighlighter } from '../types';
import type { CodeFindState } from './code-find';
import { LONG_LINE, lineSegments, type LineMark, type WindowHighlighter } from './code-segments';
import { lineOf, wordEnd } from './code-text';

/** Pixel height of a code line; the stylesheet uses the same value. */
export const LINE_HEIGHT = 19;
/** Lines drawn above and below the visible ones, so short scrolls need no redraw. */
export const OVERSCAN = 40;
/** Lines assumed visible before the pane has a size (a detached or hidden pane). */
const FALLBACK_ROWS = 40;

export interface CodeWindow {
	from: number;
	to: number;
}

/** The lines to draw for a scroll position and viewport height. */
export function visibleWindow(scrollTop: number, height: number, count: number): CodeWindow {
	const first = Math.floor(Math.max(0, scrollTop) / LINE_HEIGHT);
	const rows = height > 0 ? Math.ceil(height / LINE_HEIGHT) + 1 : FALLBACK_ROWS;
	return {
		from: Math.max(0, first - OVERSCAN),
		to: Math.min(count, first + rows + OVERSCAN),
	};
}

const SQUIGGLE: Partial<Record<string, string>> = {
	error: 'sq-error',
	warning: 'sq-warning',
	info: 'sq-info',
};

/** Squiggle marks per 0-based line (an unknown severity is drawn as an error). */
function diagnosticMarks(
	lines: readonly string[],
	diagnostics: readonly VbaDiagnosticEntry[],
	window: CodeWindow,
): Map<number, LineMark[]> {
	const marks = new Map<number, LineMark[]>();
	for (const item of diagnostics) {
		const index = Math.trunc(item.line) - 1;
		if (index < window.from || index >= window.to) continue;
		const text = lines[index] ?? '';
		const start = Math.min(Math.max(0, Math.trunc(item.column) - 1), Math.max(0, text.length - 1));
		const end = item.length ? Math.min(text.length, start + item.length) : wordEnd(text, start);
		const list = marks.get(index) ?? [];
		list.push({
			start,
			end: Math.max(end, start + 1),
			className: SQUIGGLE[item.severity] ?? 'sq-error',
		});
		marks.set(index, list);
	}
	return marks;
}

/** Find marks per 0-based line for the matches inside the window. */
function findMarks(
	starts: readonly number[],
	find: CodeFindState,
	window: CodeWindow,
	marks: Map<number, LineMark[]>,
): void {
	if (!find.open || !find.query) return;
	const low = starts[window.from] ?? 0;
	const high = starts[window.to] ?? Number.POSITIVE_INFINITY;
	// The matches are sorted: binary search the first one in the window.
	let left = 0;
	let right = find.matches.length;
	while (left < right) {
		const mid = (left + right) >> 1;
		if ((find.matches[mid] ?? 0) < low) left = mid + 1;
		else right = mid;
	}
	for (let index = left; index < find.matches.length; index++) {
		const at = find.matches[index]!;
		if (at >= high) break;
		const line = lineOf(starts, at);
		const start = at - (starts[line] ?? 0);
		const list = marks.get(line) ?? [];
		const current = index === find.current ? ' find-current' : '';
		list.push({ start, end: start + find.query.length, className: `find-match${current}` });
		marks.set(line, list);
	}
}

/** The columns drawn of a line longer than {@link LONG_LINE}: the visible ones and a margin. */
export interface ColumnWindow {
	from: number;
	to: number;
	/** Pixel width of one column (the font is monospaced). */
	width: number;
}

/** Columns to draw of a long line for a horizontal scroll position and viewport width. */
export function visibleColumns(scrollLeft: number, width: number, charWidth: number): ColumnWindow {
	const size = charWidth > 0 ? charWidth : 8;
	const first = Math.floor(Math.max(0, scrollLeft) / size);
	const count = Math.ceil((width > 0 ? width : 1200) / size);
	return { from: Math.max(0, first - 200), to: first + count + 200, width: size };
}

/** Columns a tab advances to the next multiple of; the stylesheet's `tab-size`. */
export const TAB_SIZE = 4;

/** The part of a long line to draw: code units `from`..`to`, starting at column `column`. */
export interface LineSlice {
	from: number;
	to: number;
	column: number;
}

/**
 * Which part of a line longer than {@link LONG_LINE} to draw for a column window, or null to draw
 * it whole. Where a code unit sits is its column only while every one before it is printable
 * ASCII (one column each) or a tab (to the next tab stop): a wide, combining or astral character
 * before the window makes the columns unknown, so such a line is drawn whole. The slice starts on
 * a tab stop, so the tabs drawn in it line up with the textarea's.
 */
export function lineSlice(text: string, columns: ColumnWindow): LineSlice | null {
	let column = 0;
	let from = 0;
	for (; from < text.length; from++) {
		if (column >= columns.from && column % TAB_SIZE === 0) break;
		const code = text.charCodeAt(from);
		if (code === 9) column += TAB_SIZE - (column % TAB_SIZE);
		else if (code >= 0x20 && code <= 0x7e) column++;
		else return null;
	}
	const start = column;
	let to = from;
	for (; to < text.length && column < columns.to; to++)
		column += text.charCodeAt(to) === 9 ? TAB_SIZE - (column % TAB_SIZE) : 1;
	return { from, to, column: start };
}

/** Whether any line of the window is drawn by columns (longer than {@link LONG_LINE}). */
export function hasLongLine(lines: readonly string[], window: CodeWindow): boolean {
	for (let index = window.from; index < window.to; index++)
		if ((lines[index]?.length ?? 0) > LONG_LINE) return true;
	return false;
}

export interface CodeDebugLines {
	readonly points: ReadonlySet<number>;
	readonly current: number;
	toggle?(line: number): void;
}

export interface RenderLinesInput {
	debugLines?: CodeDebugLines | null;
	lines: readonly string[];
	starts: readonly number[];
	window: CodeWindow;
	columns: ColumnWindow;
	tokens: WindowHighlighter;
	highlighter: VbaHighlighter | null;
	diagnostics: readonly VbaDiagnosticEntry[];
	find: CodeFindState;
}

/** The window's line-number and code templates. */
export function renderLines(input: RenderLinesInput): {
	numbers: TemplateResult[];
	lines: TemplateResult[];
} {
	const { lines, window, columns } = input;
	const tokens = input.tokens.tokens(lines, window.from, window.to, input.highlighter);
	const marks = diagnosticMarks(lines, input.diagnostics, window);
	findMarks(input.starts, input.find, window, marks);
	const numbers: TemplateResult[] = [];
	const drawn: TemplateResult[] = [];
	for (let index = window.from; index < window.to; index++) {
		const top = `top: ${index * LINE_HEIGHT}px`;
		const text = lines[index] ?? '';
		// A very long line is drawn only around the visible columns, shifted to where they sit.
		const slice = text.length > LONG_LINE ? lineSlice(text, columns) : null;
		const { from, to, column } = slice ?? { from: 0, to: text.length, column: 0 };
		const segments = lineSegments(
			text,
			tokens[index - window.from] ?? [],
			marks.get(index) ?? [],
			from,
			to,
		);
		const style = column ? `${top}; margin-left: ${column * columns.width}px` : top;
		const line = index + 1;
		const active = input.debugLines?.current === line;
		const point = input.debugLines?.points.has(line);
		const toggle = input.debugLines?.toggle;
		numbers.push(
			html`<div
				class="number"
				style=${top}
				data-line=${line}
				?data-breakpoint=${point}
				?data-next=${active}
				?data-toggle=${!!toggle}
				@click=${toggle ? () => toggle(line) : undefined}
				>${line}</div
			>`,
		);
		drawn.push(
			html`<div class="line" style=${style} ?data-next=${active} ?data-breakpoint=${point}
				>${segments.map((segment) =>
					segment.className
						? html`<span class=${segment.className}>${segment.text}</span>`
						: segment.text,
				)}</div
			>`,
		);
	}
	return { numbers, lines: drawn };
}
