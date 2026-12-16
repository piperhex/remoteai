// BIFF12 record framing and the basic structures of [MS-XLSB] section 2.1.4 and 2.5: a part is a
// sequence of records, each a variable-length type (1-2 bytes) and size (1-4 bytes) followed by
// its data. Every read is bounds-checked: a record that claims more bytes than its part holds, or
// a string longer than its record, makes the part corrupt instead of reading past the end.
import { WorkbookTooLargeError } from '../read/limits';

export type XlsbErrorCode = 'corrupt' | 'not-xlsb';

/** The .xlsb file cannot be read: a damaged part, or not an Excel Binary Workbook at all. */
export class XlsbError extends Error {
	readonly code: XlsbErrorCode;
	constructor(message: string, code: XlsbErrorCode = 'corrupt') {
		super(message);
		this.name = 'XlsbError';
		this.code = code;
	}
}

const corrupt = (part: string, what: string): XlsbError =>
	new XlsbError(`This Excel Binary Workbook (.xlsb) is damaged: ${what} in ${part}.`);

/** One record: its type and a view of its data (no copy). */
export interface XlsbRecord {
	type: number;
	data: Uint8Array;
}

/**
 * The records of a part. More than `maxRecords` records counts against the `maxXmlElements` load
 * limit, as the elements of an XML part do: each record stands for at least one element.
 */
export function readRecords(bytes: Uint8Array, part: string, maxRecords: number): XlsbRecord[] {
	const records: XlsbRecord[] = [];
	let at = 0;
	while (at < bytes.length) {
		let type = bytes[at++]!;
		if (type & 0x80) {
			if (at >= bytes.length) throw corrupt(part, 'a truncated record type');
			type = (type & 0x7f) | ((bytes[at++]! & 0x7f) << 7);
		}
		let size = 0;
		for (let i = 0; ; i++) {
			if (at >= bytes.length) throw corrupt(part, 'a truncated record size');
			const byte = bytes[at++]!;
			size |= (byte & 0x7f) << (7 * i);
			if (!(byte & 0x80)) break;
			if (i === 3) throw corrupt(part, 'a record size longer than four bytes');
		}
		if (size > bytes.length - at) throw corrupt(part, 'a record longer than its part');
		if (records.length >= maxRecords)
			throw new WorkbookTooLargeError(
				`${part} has more records than the load limit allows.`,
				'maxXmlElements',
				maxRecords,
			);
		records.push({ type, data: bytes.subarray(at, at + size) });
		at += size;
	}
	return records;
}

/** A colour as `BrtColor` stores it ([MS-XLSB] 2.4.324): automatic, indexed, RGB or theme. */
export interface XlsbColor {
	kind: 'auto' | 'indexed' | 'rgb' | 'theme';
	index: number;
	/** `RRGGBB`, upper case. */
	rgb: string;
	alpha: number;
	tint: number;
}

const hex = (value: number) => value.toString(16).padStart(2, '0').toUpperCase();

/** Little-endian reads over one record's data; reading past the end throws. */
export class Cursor {
	pos = 0;
	constructor(
		readonly data: Uint8Array,
		private readonly part: string,
	) {}

	get remaining(): number {
		return this.data.length - this.pos;
	}

	private need(count: number): number {
		if (count < 0 || count > this.data.length - this.pos)
			throw corrupt(this.part, 'a record shorter than its contents');
		const at = this.pos;
		this.pos += count;
		return at;
	}

	skip(count: number): void {
		this.need(count);
	}

	u8(): number {
		return this.data[this.need(1)]!;
	}

	u16(): number {
		const at = this.need(2);
		return this.data[at]! | (this.data[at + 1]! << 8);
	}

	i16(): number {
		const value = this.u16();
		return value & 0x8000 ? value - 0x10000 : value;
	}

	u32(): number {
		const at = this.need(4);
		return (
			(this.data[at]! |
				(this.data[at + 1]! << 8) |
				(this.data[at + 2]! << 16) |
				(this.data[at + 3]! << 24)) >>>
			0
		);
	}

	i32(): number {
		return this.u32() | 0;
	}

	f64(): number {
		const at = this.need(8);
		return new DataView(this.data.buffer, this.data.byteOffset + at, 8).getFloat64(0, true);
	}

	bytes(count: number): Uint8Array {
		const at = this.need(count);
		return this.data.subarray(at, at + count);
	}

	/** `count` UTF-16LE code units. */
	chars(count: number): string {
		const at = this.need(count * 2);
		let text = '';
		for (let i = 0; i < count; i += 4096) {
			const end = Math.min(count, i + 4096);
			const units: number[] = [];
			for (let j = i; j < end; j++)
				units.push(this.data[at + j * 2]! | (this.data[at + j * 2 + 1]! << 8));
			text += String.fromCharCode(...units);
		}
		return text;
	}

	/** `XLWideString`: a 32-bit character count and the characters. */
	wide(): string {
		return this.chars(this.u32());
	}

	/** `XLNullableWideString`: as {@link wide}, `undefined` for the null marker `0xFFFFFFFF`. */
	nullableWide(): string | undefined {
		const count = this.u32();
		return count === 0xffffffff ? undefined : this.chars(count);
	}

	/** `RfX` / `UncheckedRfX`: first and last row, then first and last column. */
	rfx(): { r1: number; r2: number; c1: number; c2: number } {
		const r1 = this.u32();
		const r2 = this.u32();
		const c1 = this.u32();
		const c2 = this.u32();
		return { r1, r2, c1, c2 };
	}

	/** `BrtColor`. */
	color(): XlsbColor {
		const flags = this.u8();
		const index = this.u8();
		// [MS-XLSB] 2.5.52: the tint is nTintAndShade / 32767 (Excel saves -8191 as -0.249977...).
		const tint = Math.max(-1, this.i16() / 32767);
		const r = this.u8();
		const g = this.u8();
		const b = this.u8();
		const alpha = this.u8();
		const type = flags >> 1;
		const kind = type === 1 ? 'indexed' : type === 2 ? 'rgb' : type === 3 ? 'theme' : 'auto';
		return { kind, index, rgb: hex(r) + hex(g) + hex(b), alpha, tint };
	}
}

/** The last row and column Excel addresses ([MS-XLSB] `RwLongU`, `ColLongU`). */
export const MAX_ROW = 1048575;
export const MAX_COL = 16383;

/** Whether a range lies on the sheet grid. */
export const onGrid = (range: { r1: number; r2: number; c1: number; c2: number }): boolean =>
	range.r1 <= range.r2 && range.r2 <= MAX_ROW && range.c1 <= range.c2 && range.c2 <= MAX_COL;
