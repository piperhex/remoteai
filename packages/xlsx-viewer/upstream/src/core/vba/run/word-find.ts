import { VbaHostError, type VbaHostObjects } from './host-objects';
import { literalMatches as matches } from './literal-search';
import { officeGetters, officeIndex, officeLong, officeText } from './office';
import type { VbaWireValue } from './wire';
import type { Span, WordStory, WordStoryPort } from './word-story';

export const findConstants = {
	wdFindStop: 0,
	wdFindContinue: 1,
	wdFindAsk: 2,
	wdReplaceNone: 0,
	wdReplaceOne: 1,
	wdReplaceAll: 2,
};

const parameters = [
	'FindText',
	'MatchCase',
	'MatchWholeWord',
	'MatchWildcards',
	'MatchSoundsLike',
	'MatchAllWordForms',
	'Forward',
	'Wrap',
	'Format',
	'ReplaceWith',
	'Replace',
	'MatchKashida',
	'MatchDiacritics',
	'MatchAlefHamza',
	'MatchControl',
];
const switches = ['MatchCase', 'MatchWholeWord', 'Forward'];
const supplied = (v: VbaWireValue | undefined): v is VbaWireValue => !!v && v.t !== 'missing';
const flag = (v: VbaWireValue) => (v.t === 'boolean' ? v.v : officeIndex(v) !== 0);
const bool = (v: boolean): VbaWireValue => ({ t: 'boolean', v });

function text(value: VbaWireValue): string {
	if (value.t !== 'string') throw new VbaHostError(13);
	if (value.v.length > 255) throw new VbaHostError(5854);
	return value.v;
}

function decode(value: string): string {
	return value.replace(/\^(.)/gu, (_match, key: string) => {
		if (key === 'p') return '\r';
		if (key === 't') return '\t';
		if (key === '^') return '^';
		throw new VbaHostError(445, 'Unsupported Word Find character code.');
	});
}

export function wordFind(objects: VbaHostObjects, input: WordStoryPort, story: WordStory) {
	const formatting = { name: 'ClearFormatting', call: true, params: [] };
	const stringMember = { name: 'Text', get: true, let: true };
	objects.defineClass({ name: 'Replacement', members: [stringMember, formatting] });
	objects.defineClass({
		name: 'Find',
		members: [
			stringMember,
			formatting,
			{ name: 'Execute', get: true, params: parameters },
			{ name: 'Found', get: true },
			{ name: 'Replacement', get: true },
			...[
				...switches,
				'Wrap',
				'Format',
				'MatchWildcards',
				'MatchSoundsLike',
				'MatchAllWordForms',
			].map((name) => ({ name, get: true, let: true })),
		],
	});

	return (read: () => Span, set: (next: Span) => void, selection = false) => {
		let search = '',
			replacement = '',
			found = false,
			wrap = 0;
		const options = new Map([['Forward', true]]);
		const configure = (name: string, v: VbaWireValue) => {
			if (name === 'Text' || name === 'FindText') search = text(v);
			else if (name === 'ReplaceWith') replacement = text(v);
			else if (name === 'Wrap') {
				const n = officeIndex(v);
				if (n !== 0 && n !== 1) throw new VbaHostError(445);
				wrap = n;
			} else if (switches.includes(name)) options.set(name, flag(v));
			else if (flag(v)) throw new VbaHostError(445, 'Unsupported Word Find option.');
		};
		const execute = (args: readonly VbaWireValue[]) => {
			let mode = 0;
			for (const [i, arg] of args.entries()) {
				if (!supplied(arg)) continue;
				if (i === 10) mode = officeIndex(arg);
				else configure(parameters[i]!, arg);
			}
			if (mode < 0 || mode > 2) throw new VbaHostError(4608);
			const needle = decode(search);
			if (!needle) throw new VbaHostError(445, 'A literal search string is required.');
			const source = input.text();
			if (source.length > 1_000_000) throw new VbaHostError(7);
			const before = read();
			const forward = !!options.get('Forward');
			const exact = !!options.get('MatchCase');
			const whole = !!options.get('MatchWholeWord');
			const extent = { start: 0, end: source.length };
			const initial =
				before.start === before.end || selection
					? forward
						? { ...extent, start: before.end }
						: { ...extent, end: before.start }
					: before;
			let hits = matches(
				source,
				wrap && mode === 2 ? extent : initial,
				needle,
				exact,
				whole,
				forward,
				mode === 2,
			);
			if (!hits.length && wrap)
				hits = matches(source, extent, needle, exact, whole, forward, false);
			found = hits.length > 0;
			const first = hits[0];
			if (!first) return bool(false);
			if (selection && !input.select) throw new VbaHostError(438);
			if (mode === 0) set(first);
			else {
				const value = decode(replacement);
				if (!input.replaceText) throw new VbaHostError(70);
				if (source.endsWith('\r') && hits.at(-1)!.end === source.length)
					throw new VbaHostError(4608);
				// Edit only the matched spans, from right to left, to preserve intervening formatting.
				let delta = 0;
				for (const hit of hits.reverse()) {
					const original = source.slice(hit.start, hit.end);
					const upper =
						!exact && original === original.toUpperCase() && original !== original.toLowerCase();
					const span = story.track(hit.start, hit.end);
					span.replace(upper ? value.toUpperCase() : value, 'replace');
					delta += span.read().end - hit.end;
					if (mode === 1) set(span.read());
				}
				if (mode === 2 && !selection && !wrap && before.start !== before.end)
					set({ start: before.start, end: before.end + delta });
			}
			return bool(true);
		};
		return () =>
			objects.add('Find', {
				get: officeGetters({
					...Object.fromEntries(
						[...switches, 'Format', 'MatchWildcards', 'MatchSoundsLike', 'MatchAllWordForms'].map(
							(name) => [name, () => bool(!!options.get(name))],
						),
					),
					Text: () => officeText(search),
					Found: () => bool(found),
					Wrap: () => officeLong(wrap),
					Replacement: () =>
						objects.add('Replacement', {
							get: officeGetters({ Text: () => officeText(replacement) }),
							let: (_name, _args, v) => {
								replacement = text(v);
							},
							call: () => undefined,
						}),
					Execute: execute,
				}),
				let: (name, _args, v) => configure(name, v),
				call: () => undefined,
			});
	};
}
