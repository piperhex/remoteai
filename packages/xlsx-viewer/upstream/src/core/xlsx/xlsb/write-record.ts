import { RT } from './ids';
import type { XlsbRecord } from './records';

/** Byte offset of a record's variable-length header, or the end of the part. */
export function recordStart(
	input: readonly XlsbRecord[],
	bytes: Uint8Array,
	index: number,
): number {
	const previous = input[index - 1]?.data;
	return previous ? previous.byteOffset + previous.length - bytes.byteOffset : 0;
}

export function recordBytes(chunks: readonly Uint8Array[]): Uint8Array {
	const output = new Uint8Array(chunks.reduce((n, item) => n + item.length, 0));
	let offset = 0;
	for (const item of chunks) {
		output.set(item, offset);
		offset += item.length;
	}
	return output;
}

export function cellRecord(type: number): boolean {
	return (type >= RT.cellBlank && type <= RT.fmlaError) || type === RT.cellRString;
}

/** [MS-XLSB] 2.1.4. Return the framed bytes and a view of just the payload. */
export function binaryRecord(type: number, size: number) {
	if (type < 0 || type > 0x3fff || size < 0 || size > 0x0fffffff)
		throw new RangeError('Invalid Excel binary record.');
	const header = type < 128 ? [type] : [(type & 127) | 128, type >>> 7];
	for (let length = size; ; length >>>= 7) {
		header.push(length < 128 ? length : (length & 127) | 128);
		if (length < 128) break;
	}
	const bytes = new Uint8Array(header.length + size);
	bytes.set(header);
	return { bytes, data: new DataView(bytes.buffer, header.length) };
}
