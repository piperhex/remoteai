/** Unicode text elements, with UTF-16 offsets for mapping back to styled runs. */
export const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export function graphemesOf(text: string): string[] {
	return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
}
