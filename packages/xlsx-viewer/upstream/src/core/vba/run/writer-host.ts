import { VbaHostError } from './host-objects';
import { officeGetters, officeIndex, officeText, type VbaOfficeHost } from './office';
import { wordStoryHost, type wordVbaHost } from './office-word';
import {
	unoServiceMembers,
	unoServices,
	unoCall,
	unoIndexAccess,
	unoIndexMembers,
	unoProperty,
	unoRead,
	unoString,
} from './uno-members';
import type { VbaWireObject, VbaWireValue } from './wire';
import { WordStory, type Span } from './word-story';
import { writerConstants, writerControl } from './writer-controls';
import { writerSearch, writerSearchMembers } from './writer-search';
import { paragraphMembers, writerParagraphs } from './writer-paragraphs';
import { writerTableMembers, writerTables, type WriterCellMetadata } from './writer-tables';
import { wordPositions } from './word-units';
import { writerFormatMembers, writerParagraphFormat } from './word-paragraph-format';
import { writerFont, writerFontMembers } from './word-font';

const rangeMembers = [
	...unoProperty('String'),
	...['Start', 'End', 'Text'].flatMap((name) => [unoRead(name), unoRead('get' + name)]),
];

function flag(value?: VbaWireValue) {
	return value?.t === 'boolean' ? value.v : officeIndex(value) !== 0;
}

function inserted(value?: VbaWireValue): string {
	const text = unoString(value);
	if (text.length > 1_000_000) throw new VbaHostError(7);
	// XSimpleText distinguishes paragraph breaks (CR) and line breaks (LF).
	return text.replace(/\r\n/g, '\r').replace(/\n/g, '\v');
}

interface Target {
	read(): Span;
	set?(span: Span): void;
	readonly visible?: boolean;
}

/** Writer's XSimpleText and XTextCursor subset over the same protected main
 * story as Word. The mandatory final Word paragraph mark is not user text. */
export function writerVbaHost(
	input: Parameters<typeof wordVbaHost>[0] & {
		/** Writer uses the platform line ending when reading strings. Defaults to LF. */
		readonly lineEnding?: '\n' | '\r\n';
	},
): VbaOfficeHost {
	return (objects) => {
		const story = new WordStory(input);
		const office = wordStoryHost(input, story)(objects);
		const positions = wordPositions(() => input.text());
		const last = () => {
			const text = input.text();
			return text.endsWith('\r') ? text.length - 1 : text.length;
		};
		const whole = () => ({ start: 0, end: last() });
		const selected = () => {
			const { start, end } = story.selection();
			const limit = last();
			return { start: Math.min(start, limit), end: Math.min(end, limit) };
		};
		const targets = new WeakMap<object, Target>();
		const resolve = (arg?: VbaWireValue) => {
			const key = arg?.t === 'object' && arg.id && objects.objectKey(arg.id);
			const found = key && targets.get(key);
			if (!found) throw new VbaHostError(13);
			return found;
		};
		const edit = (target: Target, replacement: string, absorb = true) => {
			const { start, end } = target.read();
			if (target.visible && !input.select) throw new VbaHostError(438);
			if (end > last()) throw new VbaHostError(5825);
			const change = story.track(start, absorb ? end : start);
			change.replace(replacement, 'replace');
			const next = change.read();
			target.set?.(absorb ? next : { start: next.end, end: next.end + end - start });
		};

		objects.defineClass({
			name: 'WriterText',
			members: [
				...rangeMembers,
				unoRead('createTextCursor'),
				unoRead('createEnumeration'),
				unoRead('createTextCursorByRange', 'aTextPosition'),
				unoCall('insertString', 'xRange', 'aString', 'bAbsorb'),
				unoCall('insertControlCharacter', 'xRange', 'nControlCharacter', 'bAbsorb'),
			],
		});
		const formatted = [...rangeMembers, ...writerFontMembers, ...writerFormatMembers];
		objects.defineClass({ name: 'WriterRange', members: formatted });
		objects.defineClass({
			name: 'WriterCell',
			members: [
				...unoProperty('String'),
				unoRead('CellName'),
				unoRead('RowSpan'),
				unoRead('Text'),
				unoRead('getText'),
				...unoServiceMembers,
			],
		});
		objects.defineClass({
			name: 'WriterParagraph',
			members: [...formatted, ...unoServiceMembers],
		});
		const paragraphs = writerParagraphs(
			objects,
			story,
			positions,
			() => input.text(),
			({ start, end }) => register('WriterParagraph', story.track(start, end)),
		);
		objects.defineClass({
			name: 'WriterCursor',
			members: [
				...formatted,
				...paragraphMembers,
				unoCall('collapseToStart'),
				unoCall('collapseToEnd'),
				unoRead('isCollapsed'),
				unoCall('gotoStart', 'bExpand'),
				unoCall('gotoEnd', 'bExpand'),
				unoCall('gotoRange', 'xRange', 'bExpand'),
				unoRead('goLeft', 'nCount', 'bExpand'),
				unoRead('goRight', 'nCount', 'bExpand'),
			],
		});

		const range = (span: Span, cursor = false): VbaWireObject =>
			register(cursor ? 'WriterCursor' : 'WriterRange', story.track(span.start, span.end));
		function register(kind: string, target: Target, cell?: WriterCellMetadata): VbaWireObject {
			let backwards = false;
			const string = () => {
				const { start, end } = target.read();
				if (end - start > 1_000_000) throw new VbaHostError(7);
				return officeText(
					input
						.text()
						.slice(start, end)
						.replace(/[\r\v]/g, input.lineEnding === '\r\n' ? '\r\n' : '\n'),
				);
			};
			const start = () => {
				const point = target.read().start;
				return range({ start: point, end: point });
			};
			const end = () => {
				const point = target.read().end;
				return range({ start: point, end: point });
			};
			const set = (span: Span) => {
				if (!target.set) throw new VbaHostError(438);
				target.set(span);
			};
			const move = (point: number, expand: boolean) => {
				const span = target.read();
				const anchor = expand ? (backwards ? span.end : span.start) : point;
				set({ start: Math.min(anchor, point), end: Math.max(anchor, point) });
				backwards = point < anchor;
			};
			const travel =
				(direction: number) =>
				([count, expand]: readonly VbaWireValue[]): VbaWireValue => {
					const n = officeIndex(count);
					if (n < 0 || n > 32767) throw new VbaHostError(5);
					const extend = flag(expand);
					const before = target.read();
					const point = backwards ? before.start : before.end;
					const items = positions.items(
						false,
						direction < 0 ? { start: 0, end: point } : { start: point, end: last() },
					);
					const steps = Math.min(n, items.count);
					const final = !steps
						? point
						: direction < 0
							? items.at(items.count - steps + 1).start
							: items.at(steps).end;
					move(final, extend);
					return { t: 'boolean', v: steps === n };
				};
			const owner = (): VbaWireObject => (kind === 'WriterCell' ? handle : text);
			const format = writerParagraphFormat(input, story, target.read);
			const font = writerFont(input, story, target.read);
			const handle = objects.add(kind, {
				get: officeGetters({
					...font.getters,
					...format.getters,
					...cell,
					...(kind === 'WriterCell' ? unoServices('com.sun.star.text.Cell') : {}),
					...(kind === 'WriterParagraph' ? unoServices('com.sun.star.text.Paragraph') : {}),
					...(kind === 'WriterCursor'
						? paragraphs.cursor(() => {
								const span = target.read();
								return backwards ? span.start : span.end;
							}, move)
						: {}),
					createEnumeration: paragraphs.enumerate,
					String: string,
					getString: string,
					Start: start,
					getStart: start,
					End: end,
					getEnd: end,
					Text: owner,
					getText: owner,
					createTextCursor: () => range({ start: 0, end: 0 }, true),
					createTextCursorByRange: ([arg]) => range(resolve(arg).read(), true),
					isCollapsed: () => {
						const span = target.read();
						return { t: 'boolean', v: span.start === span.end };
					},
					goLeft: travel(-1),
					goRight: travel(1),
				}),
				let(member, _args, value) {
					if (member === 'String') return edit(target, inserted(value));
					if (Object.hasOwn(format.getters, member)) return format.set(member, value);
					font.set(member, value);
				},
				call: (name, [a, b, c]) => {
					if (name === 'setString') edit(target, inserted(a));
					else if (name === 'insertString' || name === 'insertControlCharacter') {
						const value = name === 'insertString' ? inserted(b) : writerControl(b);
						edit(resolve(a), value, flag(c));
					} else if (name === 'gotoRange') {
						const dest = resolve(a).read();
						if (flag(b)) {
							const src = target.read();
							set({
								start: Math.min(src.start, dest.start),
								end: Math.max(src.end, dest.end),
							});
							backwards = dest.start < src.start;
						} else {
							set(dest);
							backwards = false;
						}
					} else if (name === 'gotoStart' || name === 'gotoEnd')
						move(name === 'gotoStart' ? 0 : last(), flag(a));
					else {
						const span = target.read();
						move(name === 'collapseToStart' ? span.start : span.end, false);
					}
					return undefined;
				},
			});
			targets.set(objects.objectKey(handle.id!)!, target);
			return handle;
		}
		const text = register('WriterText', { read: whole });
		objects.defineClass({ name: 'WriterSelection', members: unoIndexMembers });
		objects.defineClass({
			name: 'WriterController',
			members: [
				unoRead('ViewCursor'),
				unoRead('getViewCursor'),
				unoRead('Selection'),
				unoRead('getSelection'),
				unoRead('select', 'Selection'),
			],
		});
		objects.defineClass({
			name: 'WriterDocument',
			members: [
				...unoServiceMembers,
				...writerSearchMembers,
				...writerTableMembers,
				unoRead('Text'),
				unoRead('getText'),
				unoRead('CurrentController'),
				unoRead('getCurrentController'),
				unoRead('CurrentSelection'),
				unoRead('getCurrentSelection'),
			],
		});
		const view = register('WriterCursor', {
			read: selected,
			visible: true,
			set: (span) => story.select(span),
		});
		const selection = () => {
			const { start, end } = selected();
			const snapshot = story.track(start, end);
			return objects.add('WriterSelection', {
				get: officeGetters(
					unoIndexAccess(
						() => [snapshot.read()],
						(span) => range(span),
					),
				),
			});
		};
		const controller = objects.add('WriterController', {
			get: officeGetters({
				ViewCursor: () => view,
				getViewCursor: () => view,
				Selection: selection,
				getSelection: selection,
				select: ([arg]) => {
					story.select(resolve(arg).read());
					return { t: 'boolean', v: true };
				},
			}),
		});
		const document = objects.add('WriterDocument', {
			get: officeGetters({
				...unoServices('com.sun.star.text.TextDocument'),
				...writerTables(objects, input, story, (read, cell) =>
					register('WriterCell', { read }, cell),
				),
				...writerSearch(objects, input, story, range, resolve),
				Text: () => text,
				getText: () => text,
				CurrentSelection: selection,
				getCurrentSelection: selection,
				CurrentController: () => controller,
				getCurrentController: () => controller,
			}),
		});
		return {
			...office,
			globals: [
				...office.globals,
				{ name: 'ThisComponent', object: document },
				{ name: 'com', object: writerConstants(objects) },
			],
		};
	};
}
