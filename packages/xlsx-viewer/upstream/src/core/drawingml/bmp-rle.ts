/** Decode bottom-up BI_RLE4 / BI_RLE8. Unpainted pixels use palette index zero. */
export function decodeBmpRle(
	encoded: Uint8Array,
	palette: Uint8Array,
	width: number,
	height: number,
	depth: number,
): Uint8Array | undefined {
	const indices = new Uint8Array(width * height);
	let x = 0;
	let y = height - 1;
	for (let at = 0; at + 1 < encoded.length;) {
		const count = encoded[at++]!;
		const value = encoded[at++]!;
		if (count === 0 && value === 1) {
			const rgb = new Uint8Array(indices.length * 3);
			for (let i = 0; i < indices.length; i++) {
				const color = indices[i]! * 4;
				rgb[i * 3] = palette[color + 2]!;
				rgb[i * 3 + 1] = palette[color + 1]!;
				rgb[i * 3 + 2] = palette[color]!;
			}
			return rgb;
		}
		if (y < 0) return undefined;
		if (count === 0 && value === 0) {
			x = 0;
			y--;
			continue;
		}
		if (count === 0 && value === 2) {
			if (at + 2 > encoded.length) return undefined;
			x += encoded[at++]!;
			y -= encoded[at++]!;
			if (x >= width || y < 0) return undefined;
			continue;
		}
		const length = count || value;
		if (x + length > width) return undefined;
		const literalBytes = count ? 0 : Math.ceil((length * depth) / 8);
		const paddedBytes = literalBytes + (literalBytes & 1);
		if (at + paddedBytes > encoded.length) return undefined;
		for (let i = 0; i < length; i++) {
			const packed = count ? value : encoded[at + (depth === 4 ? i >>> 1 : i)]!;
			const index = depth === 4 ? (packed >>> (i & 1 ? 0 : 4)) & 15 : packed;
			if (index * 4 >= palette.length) return undefined;
			indices[y * width + x++] = index;
		}
		at += paddedBytes;
	}
	return undefined;
}
