/** Compare just the declared views; ZIP parts may start at unaligned archive offsets. */
export function equalByteSlices(a: Uint8Array, b: Uint8Array): boolean {
	const length = a.length;
	if (length !== b.length) return false;

	let i = 0;
	// For small parts, comparing bytes directly avoids creating two extra views.
	if (length >= 64) {
		const left = new DataView(a.buffer, a.byteOffset, length);
		const right = new DataView(b.buffer, b.byteOffset, length);
		for (; i + 4 <= length; i += 4) {
			if (left.getUint32(i, true) !== right.getUint32(i, true)) return false;
		}
	}
	for (; i < length; i++) {
		if (a[i] !== b[i]) return false;
	}
	return true;
}
