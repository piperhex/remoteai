/**
 * WOFF 1.0 to sfnt (W3C WOFF File Format 1.0): a WOFF file is an sfnt whose tables are each
 * zlib-compressed (or stored when compression would not help), behind a 44-byte header and a
 * 20-byte table directory entry per table. Unpacking restores the original font file, so a web
 * font a host passes for the screen can also be measured, subset and embedded (in a PDF).
 * DOM-free. WOFF2 (Brotli plus table transforms) is not decoded here.
 *
 * The input is untrusted: every size is checked against the file and against
 * {@link WOFF_LIMITS} before anything is allocated, and each table's inflation stops as soon as it
 * passes the length the directory declares, so a small file can never expand without bound.
 */
import { inflateRawCapped } from '../../opc/inflate-raw';
import { pad4 } from './sfnt-write';

const WOFF_SIGNATURE = 0x774f4646; // 'wOFF'
const WOFF2_SIGNATURE = 0x774f4632; // 'wOF2'
/** The sfnt flavours a WOFF 1.0 file may wrap: TrueType (1.0 and Apple's 'true') and CFF ('OTTO'). */
const FLAVORS = new Set([0x00010000, 0x74727565, 0x4f54544f]);
const HEADER = 44;
const ENTRY = 20;
const SFNT_HEADER = 12;
const SFNT_ENTRY = 16;
/** The most bytes one DEFLATE input byte can produce (258-byte matches in 2 bits, rounded up). */
const MAX_DEFLATE_RATIO = 1032;

/** The most a WOFF 1.0 file may unpack to. */
export interface WoffLimits {
	/** Bytes of one table once inflated. */
	readonly maxTableBytes: number;
	/** Bytes of the whole sfnt: its header, directory and every table, padded. */
	readonly maxSfntBytes: number;
}

/**
 * The default limits: 64 MiB for the font and any one table, above the largest Windows and Office
 * fonts (the East Asian collections are under 32 MiB).
 */
export const WOFF_LIMITS: WoffLimits = {
	maxTableBytes: 64 * 1024 * 1024,
	maxSfntBytes: 64 * 1024 * 1024,
};

/** The font format of `data` from its first four bytes. */
export function webFontFormat(data: Uint8Array): 'woff' | 'woff2' | 'other' {
	if (data.length < 4) return 'other';
	const tag = ((data[0]! << 24) | (data[1]! << 16) | (data[2]! << 8) | data[3]!) >>> 0;
	return tag === WOFF_SIGNATURE ? 'woff' : tag === WOFF2_SIGNATURE ? 'woff2' : 'other';
}

interface Entry {
	readonly tag: number;
	readonly offset: number;
	readonly compLength: number;
	readonly origLength: number;
	readonly checksum: number;
}

/** The table directory, `undefined` when it is malformed or unpacks past `limits`. */
function directory(data: Uint8Array, limits: WoffLimits): Entry[] | undefined {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const numTables = view.getUint16(12);
	const tablesStart = HEADER + numTables * ENTRY;
	if (
		!FLAVORS.has(view.getUint32(4)) ||
		view.getUint32(8) !== data.length ||
		view.getUint16(14) !== 0 ||
		numTables === 0 ||
		tablesStart > data.length
	)
		return undefined;
	const entries: Entry[] = [];
	const tags = new Set<number>();
	let total = SFNT_HEADER + numTables * SFNT_ENTRY;
	for (let i = 0; i < numTables; i++) {
		const at = HEADER + i * ENTRY;
		const entry: Entry = {
			tag: view.getUint32(at),
			offset: view.getUint32(at + 4),
			compLength: view.getUint32(at + 8),
			origLength: view.getUint32(at + 12),
			checksum: view.getUint32(at + 16),
		};
		if (
			tags.has(entry.tag) ||
			entry.offset < tablesStart ||
			entry.offset + entry.compLength > data.length ||
			entry.compLength > entry.origLength ||
			entry.origLength > limits.maxTableBytes ||
			// More than DEFLATE can produce from the stream: refused before anything is allocated.
			(entry.compLength < entry.origLength &&
				entry.origLength > entry.compLength * MAX_DEFLATE_RATIO)
		)
			return undefined;
		tags.add(entry.tag);
		total += pad4(entry.origLength);
		if (total > limits.maxSfntBytes) return undefined;
		entries.push(entry);
	}
	return entries;
}

class TableTooLong extends Error {}

/** A table's bytes: stored as they are, or a zlib stream inflated to exactly `origLength`. */
function tableBytes(data: Uint8Array, entry: Entry): Uint8Array | undefined {
	const stored = data.subarray(entry.offset, entry.offset + entry.compLength);
	if (entry.compLength === entry.origLength) return stored;
	// RFC 1950: deflate (method 8, window up to 32 KiB), no preset dictionary, header check.
	const [cmf = 0, flg = 0] = stored;
	if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7 || flg & 0x20 || ((cmf << 8) | flg) % 31 !== 0)
		return undefined;
	try {
		const bytes = inflateRawCapped(stored.subarray(2), entry.origLength, () => new TableTooLong());
		return bytes.length === entry.origLength ? bytes : undefined;
	} catch {
		// Longer than declared, or not a deflate stream.
		return undefined;
	}
}

/**
 * The sfnt inside a WOFF 1.0 file, `undefined` when `data` is not WOFF 1.0, is damaged (a
 * malformed header, a table outside the file or listed twice, a stream that does not inflate to
 * its declared length) or would unpack past `limits`.
 */
export function woffToSfnt(
	data: Uint8Array,
	limits: WoffLimits = WOFF_LIMITS,
): Uint8Array | undefined {
	if (webFontFormat(data) !== 'woff' || data.length < HEADER) return undefined;
	const entries = directory(data, limits);
	if (!entries) return undefined;
	const numTables = entries.length;
	// The sfnt directory lists tables by tag.
	entries.sort((a, b) => a.tag - b.tag);
	let entrySelector = 0;
	while (1 << (entrySelector + 1) <= numTables) entrySelector++;
	const searchRange = (1 << entrySelector) * SFNT_ENTRY;
	let total = SFNT_HEADER + numTables * SFNT_ENTRY;
	for (const entry of entries) total += pad4(entry.origLength);
	// Within `limits.maxSfntBytes`, checked with the directory.
	const out = new Uint8Array(total);
	const w = new DataView(out.buffer);
	w.setUint32(0, new DataView(data.buffer, data.byteOffset).getUint32(4));
	w.setUint16(4, numTables);
	w.setUint16(6, searchRange);
	w.setUint16(8, entrySelector);
	w.setUint16(10, numTables * SFNT_ENTRY - searchRange);
	let offset = SFNT_HEADER + numTables * SFNT_ENTRY;
	for (const [i, entry] of entries.entries()) {
		const bytes = tableBytes(data, entry);
		if (!bytes) return undefined;
		const at = SFNT_HEADER + i * SFNT_ENTRY;
		w.setUint32(at, entry.tag);
		w.setUint32(at + 4, entry.checksum);
		w.setUint32(at + 8, offset);
		w.setUint32(at + 12, entry.origLength);
		out.set(bytes, offset);
		offset += pad4(entry.origLength);
	}
	return out;
}

/** `data` as an sfnt when it is WOFF 1.0, otherwise unchanged (an sfnt, or a format left as is). */
export function sfntFromWebFont(data: Uint8Array): Uint8Array {
	return webFontFormat(data) === 'woff' ? (woffToSfnt(data) ?? data) : data;
}
