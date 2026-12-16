import { partNameKey } from './part-names';

function lastIndexOfSignature(bytes: Uint8Array, view: DataView, signature: number): number {
	for (let i = bytes.length - 4; i >= 0; i--) if (view.getUint32(i, true) === signature) return i;
	return -1;
}

/**
 * A little-endian integer of `size` bytes decoded exactly as JSZip's `DataReader.readInt` does:
 * `(result << 8) + byte`, so a 4-byte field above 2^31 is negative and an 8-byte field loses its
 * high bytes. Reading the fields any other way lets this scan and the reader locate different
 * central directories.
 */
function readInt(bytes: Uint8Array, at: number, size: number): number {
	let result = 0;
	for (let i = at + size - 1; i >= at; i--) result = (result << 8) + (bytes[i] ?? 0);
	return result;
}

/**
 * How many central-directory records the zip reader (JSZip) walks, found the way it finds them:
 * the last end-of-central-directory record anywhere in the buffer, its zip64 record when a field
 * is saturated, and the shift of the directory when data was prepended. `undefined` when the
 * directory cannot be located. Records are counted up to `limit`.
 *
 * It exists so {@link findRepeatedEntryNames} can tell that the reader folded several records into
 * one entry; it never decodes a name, so it cannot disagree with the reader about what one is.
 */
export function countCentralRecords(bytes: Uint8Array, limit: number): number | undefined {
	if (bytes.length < 22) return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const end = lastIndexOfSignature(bytes, view, 0x06054b50);
	if (end < 0 || end + 22 > bytes.length) return undefined;
	// JSZip decodes the 32-bit fields signed, so 0xFFFFFFFF is -1 to it and only the 16-bit fields
	// ever switch it to zip64; follow it exactly.
	const saturated =
		view.getUint16(end + 4, true) === 0xffff ||
		view.getUint16(end + 6, true) === 0xffff ||
		view.getUint16(end + 8, true) === 0xffff ||
		view.getUint16(end + 10, true) === 0xffff ||
		readInt(bytes, end + 12, 4) === 0xffffffff ||
		readInt(bytes, end + 16, 4) === 0xffffffff;
	let size = readInt(bytes, end + 12, 4);
	let offset = readInt(bytes, end + 16, 4);
	let expectedEnd: number;
	if (saturated) {
		const locator = lastIndexOfSignature(bytes, view, 0x07064b50);
		if (locator < 0 || locator + 20 > bytes.length) return undefined;
		let record = readInt(bytes, locator + 8, 8);
		if (record < 0 || record + 4 > bytes.length) return undefined;
		if (view.getUint32(record, true) !== 0x06064b50)
			record = lastIndexOfSignature(bytes, view, 0x06064b50);
		if (record < 0 || record + 56 > bytes.length) return undefined;
		size = readInt(bytes, record + 40, 8);
		offset = readInt(bytes, record + 48, 8);
		expectedEnd = offset + size + 20 + 12 + readInt(bytes, record + 4, 8);
	} else expectedEnd = offset + size;
	const extra = end - expectedEnd;
	if (extra < 0 || offset < 0) return undefined;
	const zero = extra > 0 && view.getUint32(end, true) !== 0x02014b50 ? extra : 0;
	let at = zero + offset;
	let count = 0;
	while (count < limit && at + 46 <= bytes.length && view.getUint32(at, true) === 0x02014b50) {
		at +=
			46 +
			view.getUint16(at + 28, true) +
			view.getUint16(at + 30, true) +
			view.getUint16(at + 32, true);
		count++;
	}
	return count;
}

/** The first of `names` that repeats an earlier one by OPC rules, or `undefined`. */
export function findCollidingName(
	names: readonly string[],
	caseSensitive: boolean,
): string | undefined {
	const seen = new Set<string>();
	for (const name of names) {
		const body = name.endsWith('/') ? name.slice(0, -1) : name;
		const key = caseSensitive ? body : partNameKey(body);
		if (seen.has(key)) return name;
		seen.add(key);
	}
	return undefined;
}

/**
 * The part name a loaded zip repeats, or `undefined`. `names` are the entry names the reader
 * produced; `bytes` is the package it read.
 *
 * JSZip keeps one entry per name (the last), and Office rejects a package that repeats a part
 * name, so a duplicate lets two readers of one file see different parts. Two checks, neither of
 * which decodes a name itself (so neither can disagree with the reader about one): the reader
 * produced fewer entries than the central directory holds records (it folded some together, which
 * also fails closed when the directory cannot be located), or two of the names it produced
 * collide. With `caseSensitive` unset a name also collides when it differs only by ASCII case or
 * by percent-encoded non-ASCII characters (ECMA-376 Part 2, 6.2.3); OpenDocument passes it set.
 * A folded repeat has no single name to report, so it returns the reader's name for an entry.
 */
export function findRepeatedEntryName(
	bytes: Uint8Array,
	names: readonly string[],
	caseSensitive = false,
): string | undefined {
	const records = countCentralRecords(bytes, names.length + 1);
	if (records !== names.length) return '(repeated entry)';
	return findCollidingName(names, caseSensitive);
}
