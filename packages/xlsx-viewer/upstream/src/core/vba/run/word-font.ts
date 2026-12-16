import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeLong, officeNumeric, officeText } from './office';
import { fontFamily, fontWeight, fontSlant, unoFontFlag } from './uno-font';
import type { VbaWireValue } from './wire';
import type { Span, WordStory, WordStoryPort } from './word-story';

export const fontConstants = { wdToggle: 9999998, wdUndefined: 9999999 };

function size(value: VbaWireValue, writer: boolean) {
	const points = officeNumeric(value);
	if (points < 1 || points > 1638) throw new VbaHostError(writer ? 5 : 5843);
	// Word truncates to half points. UNO also permits finer sizes that
	// the DOCX editor cannot save, so reject those instead of rounding.
	if (writer && !Number.isInteger(points * 2)) throw new VbaHostError(5);
	return Math.floor(points * 2) / 2;
}

function read(input: WordStoryPort, span: Span, selection = false) {
	if (!input.font) throw new VbaHostError(438);
	if (span.end - span.start > 1_000_000) throw new VbaHostError(7);
	return input.font(span, selection);
}

function write(
	input: WordStoryPort,
	story: WordStory,
	span: Span,
	patch: Parameters<NonNullable<WordStoryPort['formatFont']>>[1],
	selection = false,
) {
	const apply = input.formatFont;
	if (!apply) throw new VbaHostError(70);
	if (span.end - span.start > 1_000_000) throw new VbaHostError(7);
	story.metadata(() => apply(span, patch, selection));
}

export function wordFont(objects: VbaHostObjects, input: WordStoryPort, story: WordStory) {
	const { wdToggle, wdUndefined } = fontConstants;
	objects.defineClass({
		name: 'Font',
		members: ['Bold', 'Italic', 'Size', 'Name'].map((name) => ({ name, get: true, let: true })),
	});
	return (target: () => Span, selection = false) =>
		() => {
			const current = () => read(input, target(), selection);
			const flag = (value: boolean | null) =>
				officeLong(value === null ? wdUndefined : value ? -1 : 0);
			return objects.add('Font', {
				get: officeGetters({
					Bold: () => flag(current().bold),
					Italic: () => flag(current().italic),
					Size: () => ({ t: 'single', v: current().size ?? wdUndefined }),
					Name: () => officeText(current().family ?? ''),
				}),
				let(member, _args, value) {
					const span = target();
					if (member === 'Name')
						return write(input, story, span, { family: fontFamily(value) }, selection);
					if (member === 'Size')
						return write(input, story, span, { size: size(value, false) }, selection);
					const key = member === 'Bold' ? 'bold' : 'italic';
					const n = value.t === 'boolean' ? Number(value.v) : officeIndex(value);
					if (n === wdUndefined) return;
					let enabled = n !== 0;
					if (n === wdToggle) {
						// Word toggles the first character, then applies that result to the whole range.
						const first = read(
							input,
							{ start: span.start, end: span.start },
							selection && span.start === span.end,
						)[key];
						if (first === null) throw new VbaHostError(4605);
						enabled = !first;
					}
					write(input, story, span, { [key]: enabled }, selection);
				},
			});
		};
}

const writerFields = ['CharWeight', 'CharPosture', 'CharFontName', 'CharHeight'];
export const writerFontMembers = writerFields.map((name) => ({ name, get: true, let: true }));

let words: Intl.Segmenter | undefined;

/** Writer expands a caret strictly inside a word or space run. At a boundary
 * the same command sets insertion properties and leaves existing runs alone. */
function writerWord(text: string, point: number) {
	if (point === 0 || point === text.length) return;
	if (typeof Intl.Segmenter !== 'function') throw new VbaHostError(445);
	words ??= new Intl.Segmenter('und', { granularity: 'word' });
	if (/[\uDC00-\uDFFF]/u.test(text.charAt(point))) throw new VbaHostError(4605);
	const offset = Math.max(0, point - 8192);
	const sample = text.slice(offset, point + 8192);
	const word = words.segment(sample).containing(point - offset);
	if (!word || (!word.isWordLike && !/^[ ]+$/.test(word.segment))) return;
	const start = offset + word.index;
	if (start === point) return;
	const end = start + word.segment.length;
	if ((offset > 0 && start === offset) || (end === offset + sample.length && end < text.length))
		throw new VbaHostError(7);
	return { start, end };
}

export function writerFont(input: WordStoryPort, story: WordStory, target: () => Span) {
	const current = () => {
		const span = target();
		return span.start === span.end && input.writerCaret
			? input.writerCaret.font(span.start)
			: read(input, span);
	};
	// Writer reports a void UNO property for a mixed selection.
	const empty = { t: 'empty' } as const;
	const numeric = (value: number | null): VbaWireValue =>
		value === null ? empty : { t: 'single', v: value };
	return {
		getters: {
			CharWeight() {
				const { bold } = current();
				return numeric(bold === null ? null : bold ? fontWeight.BOLD : fontWeight.NORMAL);
			},
			CharPosture() {
				const { italic } = current();
				return italic === null ? empty : officeLong(italic ? fontSlant.ITALIC : fontSlant.NONE);
			},
			CharHeight: () => numeric(current().size),
			CharFontName() {
				const { family } = current();
				return family === null ? empty : officeText(family);
			},
		},
		set(member: string, value: VbaWireValue) {
			const span = target();
			const patch =
				member === 'CharFontName'
					? { family: fontFamily(value) }
					: member === 'CharHeight'
						? { size: size(value, true) }
						: unoFontFlag(member, value);
			const range = span.start === span.end ? writerWord(input.text(), span.start) : span;
			if (range) return write(input, story, range, patch);
			const caret = input.writerCaret;
			if (!caret) throw new VbaHostError(input.formatFont ? 438 : 70);
			story.metadata(() => caret.formatFont(span.start, patch));
		},
	};
}
