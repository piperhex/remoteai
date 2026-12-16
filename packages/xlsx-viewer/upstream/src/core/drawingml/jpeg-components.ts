/** The number of colour components of a baseline or progressive JPEG (1, 3 or 4), from its frame header. */
export function jpegComponents(bytes: Uint8Array): number | undefined {
	for (let at = 2; at + 9 < bytes.length;) {
		if (bytes[at] !== 0xff) return undefined;
		const marker = bytes[at + 1]!;
		if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
			at += 2;
			continue;
		}
		const length = (bytes[at + 2]! << 8) | bytes[at + 3]!;
		const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
		if (frame) return bytes[at + 9];
		at += 2 + length;
	}
	return undefined;
}
