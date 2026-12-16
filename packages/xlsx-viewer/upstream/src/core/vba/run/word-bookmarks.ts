import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeLong, officeText } from './office';
import type { VbaWireObject, VbaWireValue } from './wire';
import type { Span, WordStory, WordStoryPort } from './word-story';

interface Bookmark extends Span {
	name: string;
}

function asName(value?: VbaWireValue): string {
	if (value?.t !== 'string') throw new VbaHostError(13);
	return value.v;
}

export function wordBookmarks(
	objects: VbaHostObjects,
	input: WordStoryPort,
	story: WordStory,
	range: (start: number, end: number) => VbaWireObject,
	resolve: (source: VbaWireValue | undefined) => Span,
) {
	objects.defineClass({
		name: 'Bookmarks',
		defaultMember: 'Item',
		enumerable: true,
		members: [
			{ name: 'Count', get: true },
			{ name: 'ShowHidden', get: true, let: true },
			{ name: 'Exists', get: true, params: ['Name'], required: 1 },
			{ name: 'Item', get: true, params: ['Index'], required: 1 },
			{ name: 'Add', get: true, params: ['Name', 'Range'], required: 1 },
		],
	});
	objects.defineClass({
		name: 'Bookmark',
		members: [
			...['Name', 'Start', 'End', 'Empty', 'Range'].map((name) => ({ name, get: true })),
			{ name: 'Delete', call: true, params: [] },
			{ name: 'Select', call: true, params: [] },
		],
	});
	let hidden = false;
	const all = () => {
		if (!input.bookmarks) throw new VbaHostError(438);
		return input.bookmarks();
	};
	const find = (items: readonly Bookmark[], name: string) => {
		const key = name.toLowerCase();
		const matches = items.filter((item) => item.name.toLowerCase() === key);
		if (matches.length > 1) throw new VbaHostError(5941);
		return matches[0];
	};
	const generations = new Map<string, number>();
	const wrap = (item: Bookmark | undefined) => {
		if (!item) throw new VbaHostError(5941);
		const live = story.track(item.start, item.end);
		const key = item.name.toLowerCase();
		const generation = generations.get(key) ?? 0;
		const current = () => {
			live.read();
			const found = (generations.get(key) ?? 0) === generation && find(all(), item.name);
			if (!found) throw new VbaHostError(5825);
			return found;
		};
		return objects.add('Bookmark', {
			get: officeGetters({
				Name: () => officeText(current().name),
				Start: () => officeLong(story.offsets.logical(current().start)),
				End: () => officeLong(story.offsets.logical(current().end)),
				Empty: () => {
					const { start, end } = current();
					return { t: 'boolean', v: start === end };
				},
				Range: () => {
					const { start, end } = current();
					return range(start, end);
				},
			}),
			call: (member) => {
				const target = current();
				if (member === 'Select') story.select(target);
				else {
					if (!input.deleteBookmark || target.name.startsWith('_')) throw new VbaHostError(4605);
					story.metadata(() => input.deleteBookmark!(target.name));
					generations.set(key, generation + 1);
				}
				return undefined;
			},
		});
	};
	// Document indexes are alphabetical. Ranges and selections use document order.
	return (bounds?: () => Span) => {
		const entries = () => {
			const span = bounds?.();
			const items = all().filter(
				(item) => !span || (item.start >= span.start && item.end <= span.end),
			);
			return span ? items : items.sort((a, b) => a.name.localeCompare(b.name));
		};
		const visible = () => entries().filter((item) => hidden || !item.name.startsWith('_'));
		const get = (index: VbaWireValue | undefined) =>
			wrap(index?.t === 'string' ? find(entries(), index.v) : visible()[officeIndex(index) - 1]);
		return ([index]: readonly VbaWireValue[]) => {
			if (index && index.t !== 'missing') return get(index);
			return objects.add('Bookmarks', {
				get: officeGetters({
					Count: () => officeLong(visible().length),
					Item: ([key]) => get(key),
					ShowHidden: () => ({ t: 'boolean', v: hidden }),
					Exists: ([name]) => ({ t: 'boolean', v: !!find(entries(), asName(name)) }),
					Add: ([name, source]) => {
						if (!input.setBookmark) throw new VbaHostError(70);
						const text = asName(name);
						const span = !source || source.t === 'missing' ? story.selection() : resolve(source);
						const limit = bounds?.();
						if (limit && (limit.start > span.start || limit.end < span.end))
							throw new VbaHostError(4608);
						const existing = find(all(), text);
						if (
							existing?.name === text &&
							existing.start === span.start &&
							existing.end === span.end
						)
							return wrap(existing);
						story.metadata(() => input.setBookmark!(text, span));
						return wrap(find(all(), text));
					},
				}),
				let: (_member, _args, value) => {
					hidden = value.t === 'boolean' ? value.v : officeIndex(value) !== 0;
				},
				enumerate: () => {
					const items = visible();
					if (items.length > 4096) throw new VbaHostError(7);
					return items.map(wrap);
				},
			});
		};
	};
}
