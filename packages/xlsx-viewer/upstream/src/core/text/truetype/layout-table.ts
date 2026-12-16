/** Bounded reads and glyph coverage shared by OpenType layout tables. */
export const readU16 = (v: DataView, o: number) =>
	o >= 0 && o + 2 <= v.byteLength ? v.getUint16(o) : 0;
export const readU32 = (v: DataView, o: number) =>
	o >= 0 && o + 4 <= v.byteLength ? v.getUint32(o) : 0;

/** The coverage index of `glyph`, or -1. */
export function coverage(view: DataView, at: number, glyph: number): number {
	const format = readU16(view, at);
	const count = readU16(view, at + 2);
	let lo = 0;
	let hi = count - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (format === 1) {
			const value = readU16(view, at + 4 + mid * 2);
			if (value === glyph) return mid;
			if (value < glyph) lo = mid + 1;
			else hi = mid - 1;
		} else if (format === 2) {
			const record = at + 4 + mid * 6;
			if (glyph < readU16(view, record)) hi = mid - 1;
			else if (glyph > readU16(view, record + 2)) lo = mid + 1;
			else return readU16(view, record + 4) + glyph - readU16(view, record);
		} else return -1;
	}
	return -1;
}
