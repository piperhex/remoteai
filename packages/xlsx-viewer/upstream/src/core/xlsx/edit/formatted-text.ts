import { diffText } from '../../text/text-diff';
import type { Cell, PhoneticRun, RichTextRun } from '../model';

type Formatting = Pick<Cell, 'richText' | 'phonetic'>;

/** Keep formatting on untouched text. An insertion takes the preceding
 * character's font, a replacement the first replaced character's font. */
export function editedFormatting(source: Formatting, before: string, after: string): Formatting {
	const result: Formatting = {};
	if (!source.richText && !source.phonetic) return result;
	const changes = diffText(before, after);
	const runs = source.richText;
	if (runs?.length && runs.map((r) => r.text).join('') === before) {
		const next: RichTextRun[] = [];
		let i = 0;
		let pos = 0;
		let end = runs[0]!.text.length;
		const advance = () => {
			while (pos >= end && i + 1 < runs.length) end += runs[++i]!.text.length;
		};
		const add = (text: string) => {
			if (!text) return;
			const run = runs[i]!;
			const previous = next.at(-1);
			if (previous && previous.font === run.font) previous.text += text;
			else next.push({ ...run, text });
		};
		const copy = (until: number) => {
			while (pos < until) {
				advance();
				const stop = Math.min(end, until);
				add(before.slice(pos, stop));
				pos = stop;
			}
		};
		for (const change of changes) {
			copy(change.fromStart);
			if (change.fromStart !== change.fromEnd || pos === 0) advance();
			add(after.slice(change.toStart, change.toEnd));
			pos = change.fromEnd;
		}
		copy(before.length);
		if (next.length) result.richText = next;
	}
	if (source.phonetic) {
		const kept: PhoneticRun[] = [];
		let i = 0;
		let offset = 0;
		let last = 0;
		for (const run of source.phonetic.runs) {
			if (run.sb < last || run.eb <= run.sb || run.eb > before.length) continue;
			last = run.eb;
			while (i < changes.length && changes[i]!.fromEnd <= run.sb) {
				const change = changes[i++]!;
				offset = change.toEnd - change.fromEnd;
			}
			if (i < changes.length && changes[i]!.fromStart < run.eb) continue;
			kept.push({ ...run, sb: run.sb + offset, eb: run.eb + offset });
		}
		if (kept.length || source.phonetic.properties)
			result.phonetic = { ...source.phonetic, runs: kept };
	}
	return result;
}

export function editNoteText(note: Formatting & { text: string }, text: string): void {
	if (text === note.text) return;
	const formatting = editedFormatting(note, note.text, text);
	delete note.richText;
	delete note.phonetic;
	Object.assign(note, formatting, { text });
}
