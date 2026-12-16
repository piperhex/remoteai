import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex } from './office';
import { unoRead } from './uno-members';
import type { VbaWireObject, VbaWireValue } from './wire';
import type { Span, WordStory } from './word-story';
import type { wordPositions } from './word-units';

export const paragraphMembers = [
	unoRead('isStartOfParagraph'),
	unoRead('isEndOfParagraph'),
	unoRead('gotoStartOfParagraph', 'bExpand'),
	unoRead('gotoEndOfParagraph', 'bExpand'),
	unoRead('gotoNextParagraph', 'bExpand'),
	unoRead('gotoPreviousParagraph', 'bExpand'),
];

/** Reuse the main story's paragraph offsets. Exclude the separator from each
 * paragraph's String and retain one live position per open enumeration. */
export function writerParagraphs(
	objects: VbaHostObjects,
	story: WordStory,
	positions: ReturnType<typeof wordPositions>,
	text: () => string,
	range: (span: Span) => VbaWireObject,
) {
	const at = (point: number) => {
		const source = text();
		if (!source.length) return { start: 0, end: 0, next: undefined };
		const { start, end: past } = positions.items(true, { start: point, end: point }).at(1);
		if (source.endsWith('\r\u0007', past)) throw new VbaHostError(438);
		const end = source.endsWith('\r', past) ? past - 1 : past;
		return { start, end, next: past < source.length ? past : undefined };
	};
	objects.defineClass({
		name: 'WriterParagraphs',
		members: [unoRead('hasMoreElements'), unoRead('nextElement')],
	});
	const enumerate = () => {
		const cursor = story.track(0, 0);
		let finished = false;
		return objects.add('WriterParagraphs', {
			get: officeGetters({
				hasMoreElements: () => ({ t: 'boolean', v: !finished }),
				nextElement: () => {
					if (finished) throw new VbaHostError(9);
					const { start, end, next } = at(cursor.read().start);
					const item = range({ start, end });
					if (next === undefined) finished = true;
					else cursor.set({ start: next, end: next });
					return item;
				},
			}),
		});
	};
	const cursor = (point: () => number, move: (destination: number, expand: boolean) => void) => {
		const travel =
			(to: 'start' | 'end' | 'next' | 'previous') =>
			([expand]: readonly VbaWireValue[]): VbaWireValue => {
				const extend = expand?.t === 'boolean' ? expand.v : officeIndex(expand) !== 0;
				const paragraph = at(point());
				const destination =
					to === 'previous'
						? paragraph.start > 0
							? at(paragraph.start - 1).start
							: undefined
						: paragraph[to];
				if (destination !== undefined) move(destination, extend);
				return { t: 'boolean', v: destination !== undefined };
			};
		const check = (key: 'start' | 'end') => (): VbaWireValue => {
			const position = point();
			return { t: 'boolean', v: at(position)[key] === position };
		};
		return {
			isStartOfParagraph: check('start'),
			isEndOfParagraph: check('end'),
			gotoStartOfParagraph: travel('start'),
			gotoEndOfParagraph: travel('end'),
			gotoNextParagraph: travel('next'),
			gotoPreviousParagraph: travel('previous'),
		};
	};
	return { enumerate, cursor };
}
