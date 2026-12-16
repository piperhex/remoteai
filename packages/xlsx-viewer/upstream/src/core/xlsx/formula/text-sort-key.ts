// Sort keys for `compareText`: a sort compares each text with about log2(n) others, and
// `compareText` walks both texts in script for every pair, so texts that share a long beginning
// (codes, paths, generated labels) cost their whole length per comparison. A key turns an ASCII
// text into its primary weights once; the engine then compares two keys natively.
import { compareText } from './text-compare';
import { ASCII_WEIGHT } from './text-weights';

/** Code units a key is built from at a time (`String.fromCharCode` takes them as arguments). */
const CHUNK = 4096;

/**
 * The primary sort key of an ASCII text: the weight of each character as one code unit, the
 * ignorable characters (hyphens, apostrophes) left out. Two keys order as the primary level of
 * `compareText` orders their texts; undefined for a text with a character outside ASCII, which
 * needs the full comparison.
 */
export function textSortKey(text: string): string | undefined {
	const weights: number[] = [];
	let key = '';
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		if (code >= 0x80) return undefined;
		const weight = ASCII_WEIGHT[code] as number;
		if (weight < 0) continue;
		weights.push(weight);
		if (weights.length === CHUNK) {
			key += String.fromCharCode(...weights);
			weights.length = 0;
		}
	}
	return key + String.fromCharCode(...weights);
}

/**
 * `compareText(a, b, caseSensitive)` given their keys (`textSortKey`): keys that differ decide
 * it, as the primary level would; equal keys, or a text without one, take the full comparison.
 */
export function compareTextByKey(
	a: string,
	keyA: string | undefined,
	b: string,
	keyB: string | undefined,
	caseSensitive = false,
): number {
	if (keyA !== undefined && keyB !== undefined && keyA !== keyB) return keyA < keyB ? -1 : 1;
	return compareText(a, b, caseSensitive);
}
