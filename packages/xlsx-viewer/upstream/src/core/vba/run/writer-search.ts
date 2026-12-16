import { VbaHostError, type VbaHostObjects } from './host-objects';
import { literalMatches } from './literal-search';
import { officeGetters, officeIndex, officeLong, officeText } from './office';
import { unoIndexAccess, unoIndexMembers, unoProperty, unoRead, unoString } from './uno-members';
import type { VbaWireObject, VbaWireValue } from './wire';
import type { Span, WordStory, WordStoryPort } from './word-story';

export const writerSearchMembers = [
	unoRead('createSearchDescriptor'),
	unoRead('createReplaceDescriptor'),
	unoRead('findFirst', 'xDesc'),
	unoRead('findNext', 'xStartAt', 'xDesc'),
	unoRead('findAll', 'xDesc'),
	unoRead('replaceAll', 'xDesc'),
];

interface Descriptor {
	search: string;
	replacement?: string;
	flags: Set<string>;
}
const flags = ['SearchCaseSensitive', 'SearchWords', 'SearchBackwards', 'SearchRegularExpression'];

export function writerSearch(
	objects: VbaHostObjects,
	input: WordStoryPort,
	story: WordStory,
	range: (span: Span) => VbaWireObject,
	resolve: (value?: VbaWireValue) => { read(): Span },
) {
	const properties = [
		...unoProperty('SearchString'),
		...flags.map((name) => ({ name, get: true, let: true, params: [] })),
	];
	objects.defineClass({ name: 'WriterSearchDescriptor', members: properties });
	objects.defineClass({
		name: 'WriterReplaceDescriptor',
		members: [...properties, ...unoProperty('ReplaceString')],
	});
	objects.defineClass({ name: 'WriterSearchResults', members: unoIndexMembers });
	const descriptors = new WeakMap<object, Descriptor>();
	const descriptor = (replace: boolean) => {
		const options: Descriptor = {
			search: '',
			flags: new Set(),
			...(replace ? { replacement: '' } : {}),
		};
		const configure = (member: string, value?: VbaWireValue) => {
			if (member === 'SearchString' || member === 'ReplaceString') {
				const text = unoString(value);
				if (text.length > 4096 || /[\r\n\v\u0007]/.test(text)) throw new VbaHostError(5);
				if (member === 'SearchString') options.search = text;
				else options.replacement = text;
				return;
			}
			const enabled = value?.t === 'boolean' ? value.v : officeIndex(value) !== 0;
			if (enabled && member === 'SearchRegularExpression') throw new VbaHostError(445);
			if (enabled) options.flags.add(member);
			else options.flags.delete(member);
		};
		const handle = objects.add(replace ? 'WriterReplaceDescriptor' : 'WriterSearchDescriptor', {
			get(member) {
				if (member.endsWith('SearchString')) return officeText(options.search);
				if (member.endsWith('ReplaceString')) return officeText(options.replacement!);
				return { t: 'boolean', v: options.flags.has(member) };
			},
			let: (member, _args, value) => configure(member, value),
			call: (member, [arg]) => {
				configure(member.slice(3), arg);
				return undefined;
			},
		});
		descriptors.set(objects.objectKey(handle.id!)!, options);
		return handle;
	};
	const search = (
		mode: 'find' | 'all' | 'replace',
		value?: VbaWireValue,
		after?: Span,
	): VbaWireValue => {
		const key = value?.t === 'object' && value.id && objects.objectKey(value.id);
		const options = key && descriptors.get(key);
		if (!options || (mode === 'replace' && options.replacement === undefined))
			throw new VbaHostError(13);
		const text = input.text();
		if (text.length > 1_000_000) throw new VbaHostError(7);
		const end = text.endsWith('\r') ? text.length - 1 : text.length;
		const forward = !options.flags.has('SearchBackwards');
		const region = {
			start: after && forward ? after.end : 0,
			end: after && !forward ? after.start : end,
		};
		const hits = literalMatches(
			text,
			region,
			options.search,
			options.flags.has('SearchCaseSensitive'),
			options.flags.has('SearchWords'),
			forward,
			mode !== 'find',
		);
		if (mode === 'find') return hits[0] ? range(hits[0]) : { t: 'object', id: null };
		if (mode === 'all') {
			if (!forward) hits.reverse();
			// Charge each live result against the session object budget, including abandoned lists.
			const results = hits.map((hit) => range(hit));
			return objects.add('WriterSearchResults', {
				get: officeGetters(
					unoIndexAccess(
						() => results,
						(item) => item,
					),
				),
			});
		}
		const replacement = options.replacement!;
		if (!input.replaceText) throw new VbaHostError(70);
		if (hits.length * replacement.length > 1_000_000) throw new VbaHostError(7);
		for (const { start, end } of hits.reverse())
			story.track(start, end).replace(replacement, 'replace');
		return officeLong(hits.length);
	};
	return {
		createSearchDescriptor: () => descriptor(false),
		createReplaceDescriptor: () => descriptor(true),
		findFirst: ([arg]: readonly VbaWireValue[]) => search('find', arg),
		findNext: ([start, arg]: readonly VbaWireValue[]) => search('find', arg, resolve(start).read()),
		findAll: ([arg]: readonly VbaWireValue[]) => search('all', arg),
		replaceAll: ([arg]: readonly VbaWireValue[]) => search('replace', arg),
	};
}
