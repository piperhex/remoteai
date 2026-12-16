// Builders for BIFF12 records in tests: little-endian fields, strings and the record framing.
export const u8 = (value: number) => [value & 0xff];
export const u16 = (value: number) => [value & 0xff, (value >> 8) & 0xff];
export const u32 = (value: number) => [
	value & 0xff,
	(value >>> 8) & 0xff,
	(value >>> 16) & 0xff,
	(value >>> 24) & 0xff,
];
export const f64 = (value: number) => {
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, value, true);
	return [...new Uint8Array(view.buffer)];
};
/** UTF-16LE characters without a length. */
export const chars = (text: string) => [...text].flatMap((char) => u16(char.charCodeAt(0)));
/** `XLWideString`. */
export const wide = (text: string) => [...u32(text.length), ...chars(text)];

/** One record: its type and size as variable-length fields, then the data. */
export function record(type: number, ...data: number[][]): number[] {
	const body = data.flat();
	const head = type < 0x80 ? [type] : [(type & 0x7f) | 0x80, type >> 7];
	const size: number[] = [];
	let rest = body.length;
	do {
		size.push((rest & 0x7f) | (rest > 0x7f ? 0x80 : 0));
		rest >>= 7;
	} while (rest);
	return [...head, ...size, ...body];
}

export const part = (...records: number[][]) => new Uint8Array(records.flat());

/** The `Cell` structure: column, style index and flags. */
export const cell = (col: number, style = 0) => [...u32(col), ...u32(style)];

/** A `CellParsedFormula`: the tokens and their extra data, each with a 32-bit size. */
export const parsed = (rgce: number[], extra: number[] = []) => [
	...u32(rgce.length),
	...rgce,
	...u32(extra.length),
	...extra,
];
