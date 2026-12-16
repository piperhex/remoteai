import { TWIPS_PER_INCH, TWIPS_PER_POINT } from '../../units/constants';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeLong, officeNumeric } from './office';
import { paragraphAdjust } from './uno-font';
import { fontConstants } from './word-font';
import type { Span, WordStory, WordStoryPort } from './word-story';
import type { VbaWireValue } from './wire';

export const alignmentConstants = {
	wdAlignParagraphLeft: 0,
	wdAlignParagraphCenter: 1,
	wdAlignParagraphRight: 2,
	wdAlignParagraphJustify: 3,
};
const wordAlign = ['left', 'center', 'right', 'justify'] as const;
const writerAlign = {
	left: paragraphAdjust.LEFT,
	right: paragraphAdjust.RIGHT,
	center: paragraphAdjust.CENTER,
	justify: paragraphAdjust.BLOCK,
	start: paragraphAdjust.START,
	end: paragraphAdjust.END,
};
const maxPoints = 1584;
const mm100PerInch = 2540;
const { wdUndefined } = fontConstants;

type Patch = Parameters<NonNullable<WordStoryPort['formatParagraph']>>[1];

function paragraphAccess(
	input: WordStoryPort,
	story: WordStory,
	target: () => Span,
	writer: boolean,
) {
	const bounds = () => {
		const { start, end } = target();
		if (end - start > 1_000_000) throw new VbaHostError(7);
		// Word excludes the next paragraph if the selection ends exactly at its
		// start. Writer includes it, even when only the separator was selected.
		if (writer) return { start, end };
		const text = input.text();
		if (end > start && text.endsWith('\r', end)) return { start, end: end - 1 };
		if (end - start >= 2 && text.endsWith('\r\u0007', end)) return { start, end: end - 2 };
		if (start === text.length && text.endsWith('\r')) return { start: start - 1, end: start - 1 };
		return { start, end };
	};
	return {
		read() {
			if (!input.paragraphFormat) throw new VbaHostError(438);
			return input.paragraphFormat(bounds(), writer);
		},
		write(patch: Patch) {
			const apply = input.formatParagraph;
			if (!apply) throw new VbaHostError(70);
			const span = bounds();
			story.metadata(() => apply(span, patch));
		},
	};
}

const fields = ['Alignment', 'SpaceBefore', 'SpaceAfter'].map((name) => ({
	name,
	get: true,
	let: true,
}));
export const paragraphFormatMembers = [...fields, { name: 'Format', get: true }];

export function wordParagraphFormat(
	objects: VbaHostObjects,
	input: WordStoryPort,
	story: WordStory,
) {
	objects.defineClass({ name: 'ParagraphFormat', members: fields });
	return (target: () => Span) => {
		const { read, write } = paragraphAccess(input, story, target, false);
		const spacing = (n: number | null): VbaWireValue => ({ t: 'single', v: n ?? wdUndefined });
		const getters = {
			Alignment() {
				const { align } = read();
				if (align === null) return officeLong(wdUndefined);
				if (align === 'start' || align === 'end') throw new VbaHostError(4605);
				return officeLong(wordAlign.indexOf(align));
			},
			SpaceBefore: () => spacing(read().beforePt),
			SpaceAfter: () => spacing(read().afterPt),
		};
		const set = (member: string, _args: readonly VbaWireValue[], value: VbaWireValue) => {
			const n = member === 'Alignment' ? officeIndex(value) : officeNumeric(value);
			if (n === wdUndefined) return;
			if (member === 'Alignment') {
				const align = wordAlign[n];
				if (!align) throw new VbaHostError(n < 0 || n > 9 ? 5148 : 4605);
				return write({ align });
			}
			if (n < 0 || n > maxPoints) throw new VbaHostError(5149);
			const points = Math.round(n * TWIPS_PER_POINT) / TWIPS_PER_POINT;
			write(member === 'SpaceBefore' ? { beforePt: points } : { afterPt: points });
		};
		const format = () => objects.add('ParagraphFormat', { get: officeGetters(getters), let: set });
		return { getters: { ...getters, Format: format }, set, format };
	};
}

export const writerFormatMembers = ['ParaAdjust', 'ParaTopMargin', 'ParaBottomMargin'].map(
	(name) => ({ name, get: true, let: true }),
);

export function writerParagraphFormat(input: WordStoryPort, story: WordStory, target: () => Span) {
	const { read, write } = paragraphAccess(input, story, target, true);
	const empty = { t: 'empty' } as const;
	const margin = (top: boolean) => {
		// Writer exposes upper and lower spacing as one attribute: either
		// differing across paragraphs makes both values void.
		const { beforePt, afterPt } = read();
		if (beforePt === null || afterPt === null) return empty;
		const twips = Math.round((top ? beforePt : afterPt) * TWIPS_PER_POINT);
		return officeLong(Math.round((twips * mm100PerInch) / TWIPS_PER_INCH));
	};
	return {
		getters: {
			ParaAdjust() {
				const { align } = read();
				return align === null ? empty : officeLong(writerAlign[align]);
			},
			ParaTopMargin: () => margin(true),
			ParaBottomMargin: () => margin(false),
		},
		set(member: string, value: VbaWireValue) {
			const n = officeIndex(value);
			if (member === 'ParaAdjust') {
				const align = (Object.keys(writerAlign) as (keyof typeof writerAlign)[]).find(
					(key) => writerAlign[key] === n,
				);
				if (!align) throw new VbaHostError(5);
				return write({ align });
			}
			const points = Math.round((n * TWIPS_PER_INCH) / mm100PerInch) / TWIPS_PER_POINT;
			if (points < 0 || points > maxPoints) throw new VbaHostError(5);
			write(member === 'ParaTopMargin' ? { beforePt: points } : { afterPt: points });
		},
	};
}
