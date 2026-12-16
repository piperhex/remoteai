// Offsets the XML parser records are into its own text: they are mapped back to the source's.

/** Maps the parser's offsets (`LiteElement.sourceStart`, `sourceEnd`…) to the source's. */
export interface SourceOffsets {
	/** The source offset of the character at parser offset `offset`. */
	start(offset: number): number;
	/** The source offset that ends a span ending at parser offset `offset`. */
	end(offset: number): number;
}

/**
 * Maps the parser's offsets back to the source's. The parser drops a byte order mark and the CR of
 * every CR LF (Word ends its XML declaration with one; EndNote breaks a citation's `w:fldData`
 * into CR LF lines; some pictures come indented with them), and turns a lone CR into a line feed.
 * Undefined when the parser's text is not the source read that way (XML 1.1 line ends).
 */
export function sourceOffsets(sourceXml: string, parsed: string): SourceOffsets | undefined {
	// Parser offsets of the dropped characters, in order: a dropped character k, at source offset
	// s, sits before parser offset s - k.
	const dropped: number[] = [];
	if (sourceXml.charCodeAt(0) === 0xfeff) dropped.push(0);
	for (let at = sourceXml.indexOf('\r'); at >= 0; at = sourceXml.indexOf('\r', at + 1))
		if (sourceXml.charCodeAt(at + 1) === 10) dropped.push(at - dropped.length);
	if (sourceXml.length - dropped.length !== parsed.length) return undefined;
	if (dropped.length > 1 || (dropped.length === 1 && dropped[0] !== 0)) {
		const read = (sourceXml.charCodeAt(0) === 0xfeff ? sourceXml.slice(1) : sourceXml).replace(
			/\r\n?/g,
			'\n',
		);
		if (read !== parsed) return undefined;
	}
	/** How many dropped characters sit before parser offset `offset` (at it too, when `at`). */
	const before = (offset: number, at: boolean): number => {
		let low = 0;
		let high = dropped.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (dropped[middle]! < offset || (at && dropped[middle] === offset)) low = middle + 1;
			else high = middle;
		}
		return low;
	};
	return {
		start: (offset) => offset + before(offset, true),
		end: (offset) => offset + before(offset, false),
	};
}
