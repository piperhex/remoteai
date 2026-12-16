import { NS, first } from '../../xml/index';
import { MAX_COL, MAX_ROW } from '../address';
import type { Comment } from '../model';

type NoteBox = NonNullable<Comment['noteBox']>;

export function validNoteAnchor(value: unknown): value is number[] {
	return (
		Array.isArray(value) &&
		value.length === 8 &&
		value.every(
			(n, index) => Number.isInteger(n) && Math.abs(n) <= (index % 4 === 0 ? MAX_COL : MAX_ROW),
		)
	);
}

/** Read only the numeric position and flags. VML styles and markup from a
 * source shape must never be interpolated directly into a regenerated shape. */
export class NoteBoxes {
	private readonly boxes = new Map<number, NoteBox>();

	read(shape: Element, data: Element): void {
		const field = (name: string) => first(data, name, NS.xv)?.textContent?.trim();
		const flag = (name: string) => /^(?:|true|t|1)$/i.test(field(name) ?? 'false');
		const row = Number(field('Row'));
		const col = Number(field('Column'));
		const raw = field('Anchor')?.split(',');
		if (
			!Number.isInteger(row) ||
			row < 0 ||
			row > MAX_ROW ||
			!Number.isInteger(col) ||
			col < 0 ||
			col > MAX_COL ||
			!raw ||
			raw.length !== 8 ||
			!raw.every((n) => /^[+-]?\d+$/.test(n.trim()))
		)
			return;
		const anchor = raw.map((n, i) => Number(n) - (i % 4 === 0 ? col : i % 4 === 2 ? row : 0));
		if (!validNoteAnchor(anchor)) return;
		const visible =
			flag('Visible') ||
			/(?:^|;)\s*visibility\s*:\s*visible\s*(?:;|$)/i.test(shape.getAttribute('style') ?? '');
		this.boxes.set(row * (MAX_COL + 1) + col, {
			anchor,
			visible,
			move: flag('MoveWithCells'),
			size: flag('SizeWithCells'),
		});
	}

	attach(comments: readonly Comment[]): void {
		for (const comment of comments) {
			if (comment.replies) continue;
			const { row, col } = comment.address;
			const box = this.boxes.get(row * (MAX_COL + 1) + col);
			if (box) comment.noteBox = box;
		}
	}
}
