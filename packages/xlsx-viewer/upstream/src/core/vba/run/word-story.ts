import { wordOffsets } from './word-units';
import type { WordTable } from './word-table-model';
import { VbaHostError } from './host-objects';

export interface Span {
	readonly start: number;
	readonly end: number;
}

interface FontProperties {
	readonly bold: boolean;
	readonly italic: boolean;
	readonly size: number;
	readonly family: string;
}
type FontState = { [K in keyof FontProperties]: FontProperties[K] | null };

interface ParagraphProperties {
	readonly align: 'left' | 'center' | 'right' | 'justify' | 'start' | 'end';
	readonly beforePt: number;
	readonly afterPt: number;
}
type ParagraphState = { [K in keyof ParagraphProperties]: ParagraphProperties[K] | null };

export type WordTableEdit =
	| { readonly kind: 'merge'; readonly source: number; readonly destination: number }
	| {
			readonly kind: 'split';
			readonly source: number;
			readonly rows: number;
			readonly columns: number;
			readonly keepParagraphsInFirstCell?: boolean;
	  };

export interface WordStoryPort {
	readonly text: () => string;
	/** Effective text properties. Null marks a property that differs across runs. */
	readonly font?: (span: Span, selection: boolean) => FontState;
	readonly formatFont?: (span: Span, patch: Partial<FontProperties>, selection: boolean) => void;
	/** Writer can retain direct formatting for the next insertion at a word boundary. */
	readonly writerCaret?: {
		font(point: number): FontState;
		formatFont(point: number, patch: Partial<FontProperties>): void;
	};
	/** Apply to the paragraphs containing both endpoints. Writer distinguishes logical
	 * start/end from left/right. Null marks disagreement between paragraphs. */
	readonly paragraphFormat?: (span: Span, logical: boolean) => ParagraphState;
	readonly formatParagraph?: (span: Span, patch: Partial<ParagraphProperties>) => void;
	readonly selection?: () => Span | undefined;
	readonly select?: (span: Span) => void;
	readonly tables?: () => readonly WordTable[];
	/** Positions point at the first character of a visible cell, in main-story offsets. */
	readonly editTable?: (edit: WordTableEdit) => void;
	readonly bookmarks?: () => readonly (Span & { name: string })[];
	readonly setBookmark?: (name: string, span: Span) => void;
	readonly deleteBookmark?: (name: string) => void;
	/** Identity of the currently accepted document, including changes with the same text. */
	readonly revision?: () => object | undefined;
	readonly replaceText?: (range: Span, value: string, typing?: boolean) => number;
}

interface Change extends Span {
	readonly structural: boolean;
	readonly next: number;
}

export function checkRange({ start, end }: Span, length: number): void {
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end < start ||
		end > length
	)
		throw new VbaHostError(4608, 'Value out of range.');
}

/** Adjust live Office ranges lazily. Keep no reference to abandoned ranges, and refuse a
 * stale handle if a different editor changed the document or its edit history expired. */
export class TextSpanHistory {
	readonly #changes: Change[] = [];
	#revision: object | string | undefined;
	#epoch = {};
	#count = 0;

	constructor(private readonly port: Pick<WordStoryPort, 'text' | 'revision'>) {}

	#version(): object | string {
		return this.port.revision?.() ?? this.port.text();
	}

	#refresh(): void {
		const revision = this.#version();
		if (this.#revision === revision) return;
		this.#revision = revision;
		this.#epoch = {};
		this.#count = 0;
		this.#changes.length = 0;
	}

	track(start: number, end: number) {
		this.#refresh();
		checkRange({ start, end }, this.port.text().length);
		const epoch = this.#epoch;
		let at = this.#count;
		const read = () => {
			this.#refresh();
			if (epoch !== this.#epoch || this.#count - at > this.#changes.length)
				throw new VbaHostError(5825, 'This range is no longer available.');
			while (at < this.#count) {
				const edit = this.#changes[at % 1024]!;
				// No safe character mapping exists inside a rearranged table.
				if (edit.structural && edit.start < end && edit.end > start) throw new VbaHostError(5825);
				at++;
				const delta = edit.next - edit.end;
				if (edit.end <= start) {
					start += delta;
					end += delta;
				} else if (edit.start < end) {
					start = Math.min(start, edit.start);
					end = Math.max(edit.next, end + delta);
				}
			}
			checkRange({ start, end }, this.port.text().length);
			return { start, end };
		};
		const set = (next: Span) => {
			checkRange(next, this.port.text().length);
			start = next.start;
			end = next.end;
			at = this.#count;
		};
		return { read, set };
	}

	accept(span: Span, next: number, structural = false): void {
		this.#revision = this.#version();
		this.#changes[this.#count++ % 1024] = { start: span.start, end: span.end, next, structural };
	}

	metadata(change: () => void): void {
		this.#refresh();
		const before = this.port.text();
		change();
		if (this.port.text() !== before) throw new VbaHostError(5825);
		this.#revision = this.#version();
	}
}

export class WordStory {
	private readonly history: TextSpanHistory;
	#tableVersion = 0;

	get tableVersion() {
		return this.#tableVersion;
	}
	readonly offsets: ReturnType<typeof wordOffsets>;

	constructor(private readonly port: WordStoryPort) {
		this.history = new TextSpanHistory(port);
		this.offsets = wordOffsets(() => port.text());
	}

	metadata(change: () => void): void {
		this.history.metadata(change);
	}

	editTable(table: Span, edit: WordTableEdit): void {
		if (!this.port.editTable) throw new VbaHostError(438);
		const before = this.port.text().length;
		this.port.editTable(edit);
		this.#tableVersion++;
		const next = table.end + (this.port.text().length - before);
		this.history.accept(table, next, true);
	}

	selection(): Span {
		const span = this.port.selection?.();
		if (!span) throw new VbaHostError(4605);
		checkRange(span, this.port.text().length);
		return span;
	}

	select(span: Span): void {
		if (!this.port.select) throw new VbaHostError(438);
		checkRange(span, this.port.text().length);
		this.port.select(span);
	}

	track(from: number, to: number) {
		const { read, set } = this.history.track(from, to);
		const replace = (value: string, where: 'before' | 'after' | 'replace', typing = false) => {
			const old = read();
			if (!this.port.replaceText) throw new VbaHostError(70);
			if (value.length > 1_000_000) throw new VbaHostError(7);
			const text = this.port.text();
			const last = text.endsWith('\r') ? text.length - 1 : text.length;
			// A Word cell's Range.Text includes its end mark. Assigning
			// text and InsertAfter both operate just before that mark.
			const cellEnd = old.end - old.start >= 2 && text.endsWith('\r\u0007', old.end);
			const end = cellEnd ? old.end - 2 : old.end;
			if (cellEnd && where !== 'before' && this.port.tables) {
				const table = this.port.tables().find((item) => item.start <= end && item.end > end);
				const row = table?.rows?.find(
					(row) => row[0] && row[0].start <= end && row.at(-1)!.end > end,
				);
				if (
					!row?.some(
						(cell) => !cell.continuation && cell.end === old.end && old.start >= cell.start,
					)
				)
					throw new VbaHostError(4605);
			}
			const point = Math.min(where === 'before' ? old.start : end, last);
			const span = where === 'replace' ? { start: old.start, end } : { start: point, end: point };
			if (cellEnd && where === 'replace' && value.endsWith('\r\u0007')) value = value.slice(0, -2);
			if (
				value.includes('\u0007') ||
				text[span.start] === '\u0007' ||
				text[span.end] === '\u0007' ||
				text.slice(span.start, span.end).includes('\u0007')
			)
				throw new VbaHostError(4605, 'This edit would change the table structure.');
			const next = this.port.replaceText(span, value, typing);
			this.history.accept(span, next);
			set(
				where === 'replace'
					? { start: old.start, end: next + (cellEnd ? 2 : 0) }
					: { start: Math.min(point, old.start), end: old.end + next - point },
			);
		};
		return { read, set, replace };
	}
}
