import { VbaHostError } from './host-objects';
import { officeIndex, officeLong } from './office';
import type { VbaWireValue } from './wire';
import type { Span } from './word-story';

export const wordUnits = { wdCharacter: 1, wdParagraph: 4 };
export const movementMembers = ['Move', 'MoveStart', 'MoveEnd'].map((name) => ({
	name,
	get: true,
	params: ['Unit', 'Count'],
}));

/** Count positions through the target. When converting back from character
 * indexes, discount the extra UTF-16 positions earlier in the list. */
function through(positions: number[], target: number, byUnit = false): number {
	let lo = 0,
		hi = positions.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (positions[mid]! - (byUnit ? mid : 0) <= target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function paragraphs(text: string) {
	const ends: number[] = [];
	for (const mark of text.matchAll(/\r\u0007?/gu)) ends.push(mark.index + mark[0].length);
	if (text.length && ends.at(-1) !== text.length) ends.push(text.length);
	return {
		floor: (position: number) => through(ends, position),
		offset: (index: number) => ends[index - 1] ?? 0,
	};
}

/** Word counts a supplementary character and a base with combining marks
 * as one character each. Keep only the offsets inside those characters. */
function characters(text: string) {
	const extra: number[] = [];
	for (const unit of text.matchAll(/\r\u0007|[^\r\n]\p{M}+|[\u{10000}-\u{10ffff}]/gu)) {
		for (let i = 1; i < unit[0].length; i++) extra.push(unit.index + i);
	}
	return {
		floor: (position: number) => position - through(extra, position),
		offset: (index: number) => index + through(extra, index, true),
	};
}

function optional(value: VbaWireValue | undefined) {
	return !value || value.t === 'missing' ? 1 : officeIndex(value);
}

/** One pair of lazy indexes per current main story. Only MoveEnd may advance
 * beyond the mandatory final paragraph mark. */
export function wordPositions(read: () => string) {
	let previous: string | undefined;
	let lines: ReturnType<typeof paragraphs> | undefined;
	let chars: ReturnType<typeof characters> | undefined;
	const positions = (paragraph: boolean) => {
		const text = read();
		if (text !== previous) {
			previous = text;
			lines = chars = undefined;
		}
		const { floor, offset } = paragraph
			? (lines ??= paragraphs(text))
			: (chars ??= characters(text));
		const ceil = (position: number) => {
			const index = floor(position);
			return offset(index) === position ? index : index + 1;
		};
		const last = text.endsWith('\r') ? text.length - 1 : text.length;
		return { floor, offset, ceil, last, length: text.length };
	};
	const items = (paragraph: boolean, { start, end }: Span) => {
		const { floor, ceil, offset, length } = positions(paragraph);
		const first = floor(paragraph && length ? Math.min(start, length - 1) : start);
		const limit = start !== end ? ceil(end) : first + (paragraph && length ? 1 : 0);
		return {
			count: limit - first,
			at(index: number): Span {
				if (index < 1 || index > limit - first) throw new VbaHostError(5941);
				const a = offset(first + index - 1),
					b = offset(first + index);
				return paragraph
					? { start: a, end: b }
					: { start: Math.max(start, a), end: Math.min(end, b) };
			},
		};
	};
	const movement = (get: () => Span, set: (next: Span) => void) => {
		const move =
			(member: 'MoveStart' | 'MoveEnd' | 'Move') =>
			([unit, count]: readonly VbaWireValue[]) => {
				const kind = optional(unit),
					n = optional(count);
				if (kind !== wordUnits.wdCharacter && kind !== wordUnits.wdParagraph)
					throw new VbaHostError(4608);
				const { start, end } = get();
				if (!n) return officeLong(0);
				const { floor, ceil, offset, last, length } = positions(kind === wordUnits.wdParagraph);
				const limit = member === 'MoveEnd' ? length : last;
				const anchor = member === 'MoveStart' || (member === 'Move' && n < 0) ? start : end;
				const point = Math.min(limit, anchor);
				// Collapsing a nonempty range consumes the first step. For paragraph
				// moves it ends at the boundary in the direction of travel.
				const collapse = member === 'Move' && start !== end ? Math.sign(n) : 0;
				const forward = n > 0;
				const base = forward !== !!collapse ? floor(point) : ceil(point);
				const index = Math.max(0, Math.min(ceil(limit), base + n - collapse));
				const target = Math.min(limit, offset(index));
				if (target === anchor && !collapse) return officeLong(0);
				set({
					start: member === 'MoveEnd' ? Math.min(start, target) : target,
					end: member === 'MoveStart' ? Math.max(end, target) : target,
				});
				return officeLong(index - base + collapse);
			};
		return { Move: move('Move'), MoveStart: move('MoveStart'), MoveEnd: move('MoveEnd') };
	};
	return { items, movement };
}

/** Word returns CR + BEL for a table cell or row mark, but counts that
 * pair as one position in Range.Start/End and in the Selection APIs.
 * Story ports and edit history continue to use raw UTF-16 offsets. */
export function wordOffsets(read: () => string) {
	let snapshot: string | undefined;
	let extra: number[] = [];
	const markers = () => {
		const text = read();
		if (text !== snapshot) {
			snapshot = text;
			extra = [];
			for (const mark of text.matchAll(/\r\u0007/g)) extra.push(mark.index + 1);
		}
		return extra;
	};
	return {
		logical: (offset: number) => offset - through(markers(), offset),
		raw: (position: number) => position + through(markers(), position, true),
	};
}
