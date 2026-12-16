import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeIndex, officeLong, officeText } from './office';
import type { VbaOfficeShape } from './office-documents';
import type { VbaWireObject, VbaWireValue } from './wire';
import { TextSpanHistory, type Span } from './word-story';
import { literalMatches } from './literal-search';
import { presentationFont } from './presentation-font';

type Unit = 'Characters' | 'Paragraphs' | 'Words';
const units: Unit[] = ['Characters', 'Paragraphs', 'Words'];

function optional(value: VbaWireValue | undefined): number | undefined {
	return !value || value.t === 'missing' ? undefined : officeIndex(value);
}

function matchFlag(v: VbaWireValue | undefined): boolean {
	if (v?.t === 'boolean') return v.v;
	const n = optional(v) ?? 0;
	if (![0, 1, -1].includes(n)) throw new VbaHostError(5);
	return !!n;
}

/** The separator belongs to the preceding word or paragraph. Locate a window
 * with a single pass, without allocating an array per character or word. */
function subset(text: string, unit: Unit, first?: number, length?: number) {
	if ((first !== undefined && first < 1) || (length !== undefined && length < 0))
		throw new VbaHostError(5);
	const offset = (first ?? 1) - 1;
	const size = length ?? (first === undefined ? text.length : 1);
	if (unit === 'Characters') {
		const start = Math.min(offset, Math.max(0, text.length - 1));
		const end = Math.min(start + size, text.length);
		return { start, end, count: end - start };
	}
	const pattern = unit === 'Paragraphs' ? /[^\r]*\r|[^\r]+$/gu : /\S+\s*|\s+/gu;
	let start = 0;
	let count = 0;
	let end = 0;
	for (const match of text.matchAll(pattern)) {
		if (count <= offset) start = match.index;
		if (count >= offset + size) break;
		end = match.index + match[0].length;
		count++;
	}
	return {
		start,
		end: size === 0 ? start : end,
		count: size === 0 || !count ? 0 : Math.max(1, count - offset),
	};
}

function normalized(text: string): string {
	if (text.length > 1_000_000) throw new VbaHostError(7);
	return text.replace(/\r?\n/g, '\r');
}

/** Reuse the editor's protected write and verify that it accepted the whole change. */
export async function replaceShapeText(item: VbaOfficeShape, result: string, signal?: AbortSignal) {
	if (!item.replaceText) throw new VbaHostError(70);
	if (result.length > 1_000_000) throw new VbaHostError(7);
	await item.replaceText(result, signal);
	if (signal?.aborted || item.text === undefined || normalized(item.text) !== normalized(result))
		throw new VbaHostError(424);
}

export function presentationTextRanges(objects: VbaHostObjects, writable: boolean) {
	const font = presentationFont(objects, writable);
	objects.defineClass({
		name: 'TextRange',
		defaultMember: 'Text',
		members: [
			{ name: 'Text', get: true, let: writable },
			{ name: 'Font', get: true },
			{ name: 'Start', get: true },
			{ name: 'Length', get: true },
			{ name: 'Count', get: true },
			{
				name: 'Find',
				get: true,
				params: ['FindWhat', 'After', 'MatchCase', 'WholeWords'],
				required: 1,
			},
			...units.map((name) => ({ name, get: true, params: ['Start', 'Length'] })),
			...(writable
				? [
						{ name: 'InsertBefore', get: true, params: ['NewText'] },
						{ name: 'InsertAfter', get: true, params: ['NewText'] },
						{ name: 'Delete', call: true },
						{
							name: 'Replace',
							get: true,
							params: ['FindWhat', 'ReplaceWhat', 'After', 'MatchCase', 'WholeWords'],
							required: 2,
						},
					]
				: []),
		],
	});
	// A collection lookup can return a fresh wrapper for the same live shape.
	// Key by the accepted shape revision and migrate it only for this run's own edits.
	const histories = new WeakMap<object, TextSpanHistory>();
	return (item: VbaOfficeShape) => {
		const text = () => normalized(item.text ?? '');
		const revision = item.revision?.() ?? item;
		const history =
			histories.get(revision) ??
			new TextSpanHistory({
				text,
				...(item.revision && { revision: item.revision }),
			});
		histories.set(revision, history);
		const range = (from: number, to: number, unit?: Unit): VbaWireObject => {
			const span = history.track(from, to);
			const edit = async (
				kind: 'InsertAfter' | 'InsertBefore' | 'Text',
				value: VbaWireValue | undefined,
				signal?: AbortSignal,
				match?: Span,
			) => {
				if (!item.replaceText || !writable) throw new VbaHostError(70);
				if (value && value.t !== 'missing' && value.t !== 'string') throw new VbaHostError(13);
				const replacement = normalized(value?.t === 'string' ? value.v : '');
				const old = span.read();
				const start = match?.start ?? (kind === 'InsertAfter' ? old.end : old.start);
				const end = match?.end ?? (kind === 'InsertBefore' ? old.start : old.end);
				const original = text();
				const result = original.slice(0, start) + replacement + original.slice(end);
				if (result.length > 1_000_000) throw new VbaHostError(7);
				const next = start + replacement.length;
				if (result !== original) {
					const before = item.revision?.() ?? item;
					await replaceShapeText(item, result, signal);
					const accepted = item.revision?.() ?? item;
					if (before !== accepted) histories.delete(before);
					histories.set(accepted, history);
					history.accept({ start, end }, next);
					span.set({ start: old.start, end: old.end + next - end });
				}
				return { start, next };
			};
			return objects.add('TextRange', {
				get(member, args, signal) {
					if (member === 'InsertBefore' || member === 'InsertAfter')
						return edit(member, args[0], signal).then(({ start, next }) => range(start, next));
					const { start, end } = span.read();
					if (member === 'Font') return font(item, span.read);
					if (member === 'Start') return officeLong(start + 1);
					if (member === 'Length') return officeLong(end - start);
					const value = text().slice(start, end);
					if (member === 'Find' || member === 'Replace') {
						const search = args[0];
						if (search?.t !== 'string') throw new VbaHostError(13);
						const offset = member === 'Find' ? 1 : 2;
						const after = optional(args[offset]) ?? 0;
						if (after < 0) throw new VbaHostError(5);
						const hit = literalMatches(
							value,
							{ start: after, end: value.length },
							normalized(search.v),
							matchFlag(args[offset + 1]),
							matchFlag(args[offset + 2]),
							true,
							false,
						)[0];
						if (!hit) return { t: 'object', id: null };
						const match = { start: start + hit.start, end: start + hit.end };
						if (member === 'Find') return range(match.start, match.end);
						if (args[1]?.t !== 'string') throw new VbaHostError(13);
						return edit('Text', args[1], signal, match).then(({ start, next }) =>
							range(start, next),
						);
					}
					if (member === 'Text') return officeText(value);
					if (member === 'Count') return officeLong(unit ? subset(value, unit).count : 1);
					const part = subset(value, member as Unit, optional(args[0]), optional(args[1]));
					return range(start + part.start, start + part.end, member as Unit);
				},
				async let(_member, _args, value, signal) {
					if (value.t !== 'string') throw new VbaHostError(13);
					await edit('Text', value, signal);
				},
				async call(_member, _args, signal) {
					await edit('Text', undefined, signal);
					return undefined;
				},
			});
		};
		return range(0, text().length);
	};
}
