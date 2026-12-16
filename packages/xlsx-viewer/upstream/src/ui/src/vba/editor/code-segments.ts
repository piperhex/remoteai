/**
 * What the code pane draws for each visible line: the host's tokens for a window of lines
 * (highlighted on demand and cached per line, so a keystroke re-highlights a few dozen lines, not
 * the module) split with the squiggles and find marks into styled segments. Work per line is
 * bounded: a line longer than {@link LONG_LINE} is not sent to the highlighter (and `code-lines`
 * draws it only around the visible columns where it can), and tokens and marks per line are
 * capped. DOM-free.
 *
 * @module vba/editor/code-segments
 */
import type { VbaHighlighter, VbaTokenKind } from '../types';
import { continues, logicalStart } from './code-text';

/** A line longer than this is drawn plain, and only around the visible columns when they are known. */
export const LONG_LINE = 2000;
/** At most this many tokens are kept for one line. */
export const MAX_LINE_TOKENS = 2000;
/** At most this many marks (squiggles, find matches) are drawn on one line. */
export const MAX_LINE_MARKS = 500;

/** A token within one line: `start` and `end` are line offsets. */
export interface LineToken {
	kind: VbaTokenKind;
	start: number;
	end: number;
}

/** A styled range within one line (a squiggle, a find match). */
export interface LineMark {
	start: number;
	end: number;
	className: string;
}

/** A run of a line's text with the classes that style it. */
export interface Segment {
	text: string;
	className: string;
}

interface Cached {
	text: string;
	continued: boolean;
	tokens: LineToken[];
}

/** How many cached lines to keep before entries outside the window are dropped. */
const CACHE_LIMIT = 4000;

export class WindowHighlighter {
	private cache = new Map<number, Cached>();
	/** Milliseconds the last highlighter call took (0 when the window came from the cache). */
	lastMs = 0;
	/** How many lines the last highlighter call covered. */
	lastLines = 0;

	/** Forget every cached line (a new highlighter or a new module). */
	reset(): void {
		this.cache.clear();
	}

	/** Tokens of lines `from` to `to` (exclusive), highlighting the window when any line changed. */
	tokens(
		lines: readonly string[],
		from: number,
		to: number,
		highlight: VbaHighlighter | null,
	): LineToken[][] {
		this.lastMs = 0;
		if (!highlight) return lines.slice(from, to).map(() => []);
		const fresh = (index: number) => {
			const entry = this.cache.get(index);
			return (
				!!entry &&
				entry.text === lines[index] &&
				entry.continued === continues(lines[index - 1] ?? '')
			);
		};
		let stale = false;
		for (let index = from; index < to && !stale; index++) stale = !fresh(index);
		if (stale) this.fill(lines, from, to, highlight);
		return lines.slice(from, to).map((_, offset) => this.cache.get(from + offset)?.tokens ?? []);
	}

	private fill(lines: readonly string[], from: number, to: number, highlight: VbaHighlighter) {
		if (this.cache.size > CACHE_LIMIT) this.cache.clear();
		const start = logicalStart(lines, from);
		// A very long line goes to the highlighter empty: it is drawn plain.
		const window = lines.slice(start, to).map((line) => (line.length > LONG_LINE ? '' : line));
		const offsets: number[] = [];
		let total = 0;
		for (const line of window) {
			offsets.push(total);
			total += line.length + 1;
		}
		const began = performance.now();
		let found: readonly { kind: VbaTokenKind; start: number; end: number }[] = [];
		try {
			found = highlight(window.join('\n'));
		} catch {
			found = [];
		}
		this.lastMs = performance.now() - began;
		this.lastLines = window.length;
		const perLine: LineToken[][] = window.map(() => []);
		let line = 0;
		const sorted = Array.isArray(found) ? [...found].sort((a, b) => a.start - b.start) : [];
		for (const token of sorted) {
			if (!(token.end > token.start)) continue;
			while (line + 1 < offsets.length && (offsets[line + 1] ?? 0) <= token.start) line++;
			// A token may run over line ends (a continued comment); split it per line.
			for (let at = line; at < window.length; at++) {
				const base = offsets[at] ?? 0;
				const length = window[at]?.length ?? 0;
				if (token.start >= base + length + 1) continue;
				if (token.end <= base) break;
				const start = Math.max(0, token.start - base);
				const end = Math.min(length, token.end - base);
				const list = perLine[at];
				if (end > start && list && list.length < MAX_LINE_TOKENS)
					list.push({ kind: token.kind, start, end });
			}
		}
		lines.slice(start, to).forEach((text, offset) => {
			const index = start + offset;
			this.cache.set(index, {
				text,
				continued: continues(lines[index - 1] ?? ''),
				tokens: perLine[offset] ?? [],
			});
		});
	}
}

const clip = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

/**
 * Split columns `from` to `to` of `text` at every token and mark edge; each segment names its token
 * kind and marks. One sweep over the sorted edges: overlapping tokens keep the earlier one, and at
 * most {@link MAX_LINE_TOKENS} tokens and {@link MAX_LINE_MARKS} marks count.
 */
export function lineSegments(
	text: string,
	tokens: readonly LineToken[],
	marks: readonly LineMark[],
	from = 0,
	to = text.length,
): Segment[] {
	const low = clip(from, 0, text.length);
	const high = clip(to, low, text.length);
	if (high <= low) return [];
	// Tokens in order, without overlaps, inside the range.
	const ordered = [...tokens].sort((a, b) => a.start - b.start);
	const kept: LineToken[] = [];
	let reached = low;
	for (const token of ordered) {
		if (kept.length >= MAX_LINE_TOKENS) break;
		const start = Math.max(token.start, reached);
		const end = Math.min(token.end, high);
		if (end <= start) continue;
		kept.push({ kind: token.kind, start, end });
		reached = end;
	}
	// Mark edges: +1 where a mark starts, -1 where it ends.
	const edges: { at: number; className: string; delta: 1 | -1 }[] = [];
	for (const mark of marks) {
		if (edges.length >= 2 * MAX_LINE_MARKS) break;
		const start = clip(mark.start, low, high);
		const end = clip(mark.end, low, high);
		if (end <= start) continue;
		edges.push({ at: start, className: mark.className, delta: 1 });
		edges.push({ at: end, className: mark.className, delta: -1 });
	}
	edges.sort((a, b) => a.at - b.at || a.delta - b.delta);
	const points = new Set<number>([low, high]);
	for (const token of kept) points.add(token.start).add(token.end);
	for (const edge of edges) points.add(edge.at);
	const sortedPoints = [...points].sort((a, b) => a - b);
	const active: string[] = [];
	const segments: Segment[] = [];
	let token = 0;
	let edge = 0;
	for (let index = 0; index + 1 < sortedPoints.length; index++) {
		const start = sortedPoints[index]!;
		const end = sortedPoints[index + 1]!;
		while (edge < edges.length && edges[edge]!.at <= start) {
			const { className, delta } = edges[edge++]!;
			if (delta > 0) active.push(className);
			else active.splice(active.indexOf(className), 1);
		}
		while (token < kept.length && kept[token]!.end <= start) token++;
		const current = kept[token];
		const kind = current && current.start <= start ? `t-${current.kind}` : '';
		const className = [kind, ...active].filter(Boolean).join(' ');
		const previous = segments.at(-1);
		if (previous && previous.className === className) previous.text += text.slice(start, end);
		else segments.push({ text: text.slice(start, end), className });
	}
	return segments;
}
