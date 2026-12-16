import { VbaHostError } from './host-objects';
import type { Span } from './word-story';

export function literalMatches(
	source: string,
	region: Span,
	needle: string,
	exact: boolean,
	whole: boolean,
	forward: boolean,
	all: boolean,
): Span[] {
	if (!needle || needle.length > 4096) throw new VbaHostError(5);
	const hits: Span[] = [];
	// Quote every metacharacter. The pattern contains only literal text.
	const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), exact ? 'gu' : 'giu');
	const word = (c: string | undefined) => !!c && /[\p{L}\p{M}\p{N}_]/u.test(c);
	pattern.lastIndex = region.start;
	for (let hit = pattern.exec(source); hit; hit = pattern.exec(source)) {
		const start = hit.index,
			end = pattern.lastIndex;
		if (end > region.end) break;
		if (start < region.start || (whole && (word(source[start - 1]) || word(source[end])))) continue;
		if (!all && !forward) hits.length = 0;
		if (hits.length >= 256) throw new VbaHostError(7, 'Too many matches.');
		hits.push({ start, end });
		if (forward && !all) break;
	}
	return hits;
}
