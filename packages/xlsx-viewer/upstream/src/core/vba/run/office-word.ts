import { VbaHostError } from './host-objects';
import {
	officeGetters,
	officeIndex,
	officeIndexedProperty,
	officeLong,
	officeReadClass,
	officeText,
	type VbaOfficeHost,
} from './office';
import type { VbaWireObject, VbaWireValue } from './wire';
import { checkRange, WordStory, type Span, type WordStoryPort } from './word-story';
import { wordBookmarks } from './word-bookmarks';
import { wordCollections } from './word-characters';
import { movementMembers, wordPositions, wordUnits } from './word-units';
import { wordTables, tableConstants, tableMembers } from './word-tables';
import { wordTyping } from './word-typing';
import { findConstants, wordFind } from './word-find';
import { alignmentConstants, wordParagraphFormat } from './word-paragraph-format';
import { fontConstants, wordFont } from './word-font';

function position(value: VbaWireValue | undefined, fallback: number): number {
	return value === undefined || value.t === 'missing' ? fallback : officeIndex(value);
}

function stringArgument(value: VbaWireValue | undefined): string {
	if (value?.t !== 'string') throw new VbaHostError(13);
	return value.v;
}

/** Word's main text story, using zero-based character positions. */
export function wordVbaHost(
	input: WordStoryPort & {
		readonly name: () => string;
	},
): VbaOfficeHost {
	return wordStoryHost(input);
}

/** Writer cursors and Word ranges in the same session share the edit history. */
export function wordStoryHost(
	input: Parameters<typeof wordVbaHost>[0],
	shared?: WordStory,
): VbaOfficeHost {
	return (objects) => {
		const story = shared ?? new WordStory(input);
		const { raw, logical } = story.offsets;
		const typing = wordTyping(objects, input, story);
		const format = wordParagraphFormat(objects, input, story);
		const font = wordFont(objects, input, story);
		const find = wordFind(objects, input, story);
		const positions = wordPositions(() => input.text());
		const whole = () => ({ start: 0, end: input.text().length });
		const endpoint = ({ start, end }: Span, member: string, value: VbaWireValue): Span => {
			const text = input.text();
			const n = Math.max(0, Math.min(raw(officeIndex(value)), text.length));
			if (member === 'End') return { start: Math.min(start, n), end: n };
			const point = n === text.length && text.endsWith('\r') ? n - 1 : n;
			return { start: point, end: Math.max(point, end) };
		};
		officeReadClass(objects, 'Application', ['Name', 'ActiveDocument', 'Selection', 'Options']);
		const collections = ['Bookmarks', 'Characters', 'Paragraphs', 'Tables'].map(
			officeIndexedProperty,
		);
		objects.defineClass({
			name: 'Document',
			members: [
				{ name: 'Name', get: true },
				{ name: 'Content', get: true },
				{ name: 'Range', get: true, params: ['Start', 'End'] },
				...collections,
			],
		});
		objects.defineClass({
			name: 'Range',
			defaultMember: 'Text',
			members: [
				{ name: 'Start', get: true, let: true },
				{ name: 'End', get: true, let: true },
				{ name: 'Duplicate', get: true },
				{ name: 'Font', get: true },
				{ name: 'ParagraphFormat', get: true },
				{ name: 'Find', get: true },
				{ name: 'Document', get: true },
				{ name: 'Select', call: true, params: [] },
				{ name: 'InRange', get: true, params: ['Range'], required: 1 },
				{ name: 'IsEqual', get: true, params: ['Range'], required: 1 },
				...collections,
				...movementMembers,
				...tableMembers,
				{ name: 'WholeStory', call: true, params: [] },
				{ name: 'SetRange', call: true, params: ['Start', 'End'], required: 2 },
				{ name: 'Collapse', call: true, params: ['Direction'] },
				{ name: 'InsertBefore', call: true, params: ['Text'], required: 1 },
				{ name: 'InsertAfter', call: true, params: ['Text'], required: 1 },
				{ name: 'Text', get: true, let: !!input.replaceText },
			],
		});
		const spans = new WeakMap<object, () => Span>();
		const resolve = (value: VbaWireValue | undefined) => {
			const key = value?.t === 'object' && value.id && objects.objectKey(value.id);
			const span = key && spans.get(key);
			if (!span) throw new VbaHostError(13);
			return span();
		};
		const range = (from: number, to: number): VbaWireObject => {
			const span = story.track(from, to);
			const handle = objects.add('Range', {
				get: officeGetters({
					Bookmarks: bookmarks(span.read),
					Find: find(span.read, span.set),
					Font: font(span.read),
					ParagraphFormat: format(span.read).format,
					...textCollections(span.read),
					...tables.members(span.read),
					...positions.movement(span.read, span.set),
					Document: () => document,
					InRange: ([value]) => {
						const a = span.read(),
							b = resolve(value);
						return { t: 'boolean', v: a.start >= b.start && a.end <= b.end };
					},
					IsEqual: ([value]) => {
						const a = span.read(),
							b = resolve(value);
						return { t: 'boolean', v: a.start === b.start && a.end === b.end };
					},
					Start: () => officeLong(logical(span.read().start)),
					End: () => officeLong(logical(span.read().end)),
					Duplicate: () => {
						const { start, end } = span.read();
						return range(start, end);
					},
					Text: () => {
						const { start, end } = span.read();
						return officeText(input.text().slice(start, end));
					},
				}),
				let: (member, _args, value) => {
					if (member === 'Text') return span.replace(stringArgument(value), 'replace');
					span.set(endpoint(span.read(), member, value));
				},
				call: (member, [first, second]) => {
					const { start, end } = span.read();
					if (member === 'Select') story.select({ start, end });
					else if (member === 'WholeStory') span.set(whole());
					else if (member === 'SetRange')
						span.set({ start: raw(officeIndex(first)), end: raw(officeIndex(second)) });
					else if (member === 'Collapse') {
						const direction = position(first, 1);
						if (direction !== 0 && direction !== 1) throw new VbaHostError(4608);
						const point = direction === 1 ? start : end;
						span.set({ start: point, end: point });
					} else
						span.replace(stringArgument(first), member === 'InsertBefore' ? 'before' : 'after');
					return undefined;
				},
			});
			spans.set(objects.objectKey(handle.id!)!, span.read);
			return handle;
		};
		const bookmarks = wordBookmarks(objects, input, story, range, resolve);
		const textCollections = wordCollections(objects, story, range, positions.items, format);
		const tables = wordTables(objects, input, story, range);
		const selected = () => story.selection();
		objects.defineClass({
			name: 'Selection',
			defaultMember: 'Text',
			members: [
				...collections,
				...movementMembers,
				...tableMembers,
				{ name: 'WholeStory', call: true, params: [] },
				{ name: 'TypeText', call: true, params: ['Text'], required: 1 },
				{ name: 'Font', get: true },
				{ name: 'ParagraphFormat', get: true },
				{ name: 'Find', get: true },
				{ name: 'TypeParagraph', call: true, params: [] },
				{ name: 'Start', get: true, let: true },
				{ name: 'End', get: true, let: true },
				{ name: 'Range', get: true },
				{ name: 'Document', get: true },
				{ name: 'Text', get: true, let: !!input.replaceText },
				{ name: 'SetRange', call: true, params: ['Start', 'End'], required: 2 },
				{ name: 'Collapse', call: true, params: ['Direction'] },
			],
		});
		const selection: VbaWireObject = objects.add('Selection', {
			get: officeGetters({
				Bookmarks: bookmarks(selected),
				Find: find(selected, (next) => story.select(next), true),
				Font: font(selected, true),
				ParagraphFormat: format(selected).format,
				...textCollections(selected),
				...tables.members(selected),
				...positions.movement(selected, (next) => story.select(next)),
				Document: () => document,
				Start: () => officeLong(logical(selected().start)),
				End: () => officeLong(logical(selected().end)),
				Range: () => {
					const { start, end } = selected();
					return range(start, end);
				},
				Text: () => {
					const { start, end } = selected();
					return officeText(input.text().slice(start, end));
				},
			}),
			let: (member, _args, value) => {
				if (member !== 'Text') return story.select(endpoint(selected(), member, value));
				const { start, end } = selected();
				const span = story.track(start, end);
				span.replace(stringArgument(value), 'replace');
				if (input.select) story.select(span.read());
			},
			call: (member, [first, second]) => {
				if (member === 'TypeText') typing.type(stringArgument(first));
				else if (member === 'WholeStory') story.select(whole());
				else if (member === 'TypeParagraph') typing.type('\r');
				else if (member === 'SetRange')
					story.select({ start: raw(officeIndex(first)), end: raw(officeIndex(second)) });
				else {
					const direction = position(first, 1);
					if (direction !== 0 && direction !== 1) throw new VbaHostError(4608);
					const point = direction ? selected().start : selected().end;
					story.select({ start: point, end: point });
				}
				return undefined;
			},
		});
		const document: VbaWireObject = objects.add('Document', {
			get: officeGetters({
				Bookmarks: bookmarks(),
				...textCollections(whole),
				Tables: tables.tables,
				Name: () => officeText(input.name()),
				Content: () => range(0, input.text().length),
				Range: ([from, to]) => {
					const length = input.text().length;
					const start = raw(position(from, 0));
					const end = raw(position(to, logical(length)));
					checkRange({ start, end }, length);
					return range(start, end);
				},
			}),
		});
		const application = objects.add('Application', {
			get: officeGetters({
				Name: () => officeText('Microsoft Word'),
				ActiveDocument: () => document,
				Selection: () => selection,
				Options: () => typing.options,
			}),
		});
		return {
			constants: objects.defineEnum({
				...wordUnits,
				...findConstants,
				...fontConstants,
				...alignmentConstants,
				...tableConstants,
				wdCollapseEnd: 0,
				wdCollapseStart: 1,
			}),
			globals: [
				{ name: 'Application', object: application },
				{ name: 'ActiveDocument', object: document },
				{ name: 'Selection', object: selection },
				{ name: 'Options', object: typing.options },
			],
			documentObject: (_module, cls) => (cls === 'Document' ? document : undefined),
		};
	};
}
