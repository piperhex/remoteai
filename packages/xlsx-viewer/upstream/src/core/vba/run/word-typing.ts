import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex } from './office';
import type { WordStory, WordStoryPort } from './word-story';

export function wordTyping(objects: VbaHostObjects, input: WordStoryPort, story: WordStory) {
	let replaceSelection = true;
	objects.defineClass({
		name: 'Options',
		members: [{ name: 'ReplaceSelection', get: true, let: true }],
	});
	const options = objects.add('Options', {
		get: officeGetters({
			ReplaceSelection: () => ({ t: 'boolean', v: replaceSelection }),
		}),
		let: (_member, _args, value) => {
			replaceSelection = value.t === 'boolean' ? value.v : officeIndex(value) !== 0;
		},
	});
	const type = (value: string) => {
		if (!value) return;
		if (value.length > 1_000_000) throw new VbaHostError(7);
		if (!input.replaceText) throw new VbaHostError(70);
		if (!input.select) throw new VbaHostError(438);
		const selection = story.selection();
		const text = input.text();
		const last = text.endsWith('\r') ? text.length - 1 : text.length;
		const start = Math.min(last, selection.start);
		let end = replaceSelection ? selection.end : start;
		const typed = value.replace(/\r\n?|\n/g, '\r');
		// Word keeps a selected paragraph mark when typing over a whole
		// paragraph, unless Enter replaces it. The final mark always survives.
		if (end > start && text[end - 1] === '\r' && (end > last || !typed.startsWith('\r'))) end--;
		const span = story.track(start, end);
		span.replace(typed, 'replace', true);
		const point = span.read().end - (end - start >= 2 && text.endsWith('\r\u0007', end) ? 2 : 0);
		story.select({ start: point, end: point });
	};
	return { type, options };
}
