// Browser-and-Node-safe ZIP central-directory indexer, guarded entry inflater, and incremental
// passthrough ZIP writer. Untouched entries are copied verbatim as raw compressed bytes with their
// stored CRC-32; only modified or added entries are compressed.
import { deflateSync } from 'fflate';
import { ieeeCrc32 } from '../digest/crc32';
import { nodeZlib } from '../digest/node-zlib';
import { inflateRawCapped } from './inflate-raw';
import { OFFICE_ZIP_DATE } from './reproducible';
import { readZipUint16, readZipUint32 } from './zip-field-readers';
import { decodeZipPath, safeZipPath } from './zip-headers';
import {
	DEFAULT_ZIP_LIMITS,
	ZipLimitError,
	isSafePartName,
	type ZipLimitKind,
	type ZipLimits,
} from './zip-limits';
import { COMPRESSED_MEDIA } from './zip-save';

/** Limits accepted by {@link indexZipArchive} and {@link inflateZipEntry}. */
export interface ZipArchiveLimits extends ZipLimits {
	/** Optional maximum uncompressed-to-compressed ratio per entry. */
	maxCompressionRatio?: number;
}

/** One indexed ZIP entry with a zero-copy slice of its raw compressed payload. */
export interface ZipArchiveEntry {
	readonly name: string;
	readonly nameBytes: Uint8Array;
	readonly method: number;
	readonly flags: number;
	readonly crc: number;
	readonly compressedSize: number;
	readonly uncompressedSize: number;
	readonly localHeaderOffset: number;
	readonly dataOffset: number;
	readonly directory: boolean;
	/** Zero-copy view into the source archive buffer. */
	readonly compressedData: Uint8Array;
}

/** Indexed ZIP archive exposing every entry in deterministic central-directory order. */
export interface ZipArchiveIndex {
	readonly entries: ReadonlyMap<string, ZipArchiveEntry>;
	readonly order: readonly string[];
	readonly totalUncompressedBytes: number;
}

/** Options for {@link inflateZipEntry}. */
export interface InflateZipEntryOptions {
	limits?: ZipArchiveLimits;
	/** Total uncompressed bytes already read across other entries in this archive. */
	alreadyRead?: number;
	/** Verify IEEE 802.3 CRC-32 against the header value after inflation. */
	verifyCrc?: boolean;
}

/** Options for {@link writeZipIncremental} and {@link writeZipIncrementalSync}. */
export interface WriteZipIncrementalOptions {
	/** DEFLATE compression level (0-9) for updated non-media entries; defaults to 3. */
	level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
	/** Timestamp written to every entry header; defaults to {@link OFFICE_ZIP_DATE}. */
	date?: Date;
	/** Additional part names to store uncompressed (`STORE`) beyond already-compressed media. */
	extraStore?: ReadonlySet<string>;
	/**
	 * Remembers the compressed form of the text parts written through it, so a later save of the
	 * same document copies a part that did not change instead of compressing it again.
	 */
	compressedParts?: CompressedPartMemo;
}

/** A compressed text part and the exact bytes and level it was made from. */
interface MemoizedPart {
	readonly raw: Uint8Array;
	readonly level: number;
	readonly crc: number;
	readonly compressed: Uint8Array;
}

/**
 * Bounded memory of compressed parts for repeated saves of one document. A part is reused only
 * when its bytes and level are identical, so the saved archive is exactly what compressing again
 * would give. Small parts are not kept (compressing them is cheap), and the oldest parts are
 * dropped once the retained raw bytes pass the limit.
 */
export class CompressedPartMemo {
	private readonly parts = new Map<string, MemoizedPart>();
	private retained = 0;

	constructor(
		private readonly maxBytes = 64 * 1024 * 1024,
		private readonly minPartBytes = 16 * 1024,
	) {}

	/** The compressed bytes for `raw` when this exact content was compressed before. */
	lookup(name: string, raw: Uint8Array, crc: number, level: number): Uint8Array | undefined {
		const part = this.parts.get(name);
		if (!part || part.crc !== crc || part.level !== level || part.raw.byteLength !== raw.byteLength)
			return undefined;
		const a = part.raw;
		const len = raw.byteLength;
		let i = 0;
		if ((a.byteOffset & 3) === 0 && (raw.byteOffset & 3) === 0 && len >= 4) {
			const words = len >>> 2;
			const ua = new Uint32Array(a.buffer, a.byteOffset, words);
			const ub = new Uint32Array(raw.buffer, raw.byteOffset, words);
			for (let w = 0; w < words; w++) {
				if (ua[w] !== ub[w]) return undefined;
			}
			i = words << 2;
		}
		for (; i < len; i++) if (a[i] !== raw[i]) return undefined;
		return part.compressed;
	}

	/** Keeps `raw` (which the caller must not modify) and its compressed form for the next save. */
	remember(
		name: string,
		raw: Uint8Array,
		crc: number,
		level: number,
		compressed: Uint8Array,
	): void {
		const previous = this.parts.get(name);
		if (previous) {
			this.retained -= previous.raw.byteLength;
			this.parts.delete(name);
		}
		if (raw.byteLength < this.minPartBytes || raw.byteLength > this.maxBytes) return;
		this.parts.set(name, { raw, level, crc, compressed });
		this.retained += raw.byteLength;
		for (const [oldest, part] of this.parts) {
			if (this.retained <= this.maxBytes) break;
			this.parts.delete(oldest);
			this.retained -= part.raw.byteLength;
		}
	}
}

const utf8Fatal = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const latin1 = new TextDecoder('latin1');
const utf8Encode = new TextEncoder();

/** Computes the unsigned IEEE 802.3 CRC-32 checksum of `bytes`. */
export function crc32(bytes: Uint8Array): number {
	return ieeeCrc32(bytes);
}

function makeLimitError(
	limits: ZipArchiveLimits | undefined,
	message: string,
	limit: number,
	kind: ZipLimitKind,
	actual?: number,
): Error {
	return limits?.createError
		? limits.createError(message, { limit, kind, actual })
		: new ZipLimitError(message, { limit, kind, actual });
}

function makeOpenError(limits: ZipArchiveLimits | undefined, message: string): Error {
	const error = new Error(message);
	return limits?.createOpenError ? limits.createOpenError(error) : error;
}

function decodeEntryName(nameBytes: Uint8Array, utf8Flag: boolean): string {
	if (utf8Flag) return utf8Fatal.decode(nameBytes);
	try {
		return utf8Fatal.decode(nameBytes);
	} catch {
		return latin1.decode(nameBytes);
	}
}

function hasHighBytes(bytes: Uint8Array): boolean {
	for (let i = 0; i < bytes.length; i++) if (bytes[i]! >= 0x80) return true;
	return false;
}

function encodeDosDateTime(date: Date): { dosTime: number; dosDate: number } {
	const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
	const dosDate = ((year - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate();
	const dosTime =
		(date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
	return { dosTime, dosDate };
}

/**
 * Parses the ZIP central directory and validates all `ZipArchiveLimits` plus safe part names and
 * local/central header consistency. Exposes zero-copy `subarray` views of every entry's raw
 * compressed payload. Returns `null` when ZIP64, multidisk, encrypted, or unsupported compression
 * methods are encountered so the caller can fall back to JSZip; security/limit violations throw.
 */
export function indexZipArchive(
	bytes: Uint8Array,
	limits: ZipArchiveLimits = {},
): ZipArchiveIndex | null {
	const label = limits.label ?? 'ZIP';
	const maxInputBytes = limits.maxInputBytes ?? DEFAULT_ZIP_LIMITS.maxInputBytes;
	const maxEntries = limits.maxEntries ?? DEFAULT_ZIP_LIMITS.maxEntries;
	const maxEntryBytes = limits.maxEntryBytes ?? DEFAULT_ZIP_LIMITS.maxEntryBytes;
	const maxTotalBytes = limits.maxTotalBytes ?? DEFAULT_ZIP_LIMITS.maxTotalBytes;
	if (bytes.byteLength > maxInputBytes) {
		throw makeLimitError(
			limits,
			`${label} package exceeds the ${Math.round(maxInputBytes / 1048576)} MiB compressed input limit`,
			maxInputBytes,
			'maxInputBytes',
			bytes.byteLength,
		);
	}
	if (bytes.length < 22) throw makeOpenError(limits, 'Invalid ZIP: archive too short');
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const bounds = (start: number, length: number): void => {
		if (start < 0 || length < 0 || start + length > bytes.length)
			throw makeOpenError(limits, 'Truncated ZIP record');
	};
	const u16 = (offset: number): number => {
		bounds(offset, 2);
		return readZipUint16(view, offset);
	};
	const u32 = (offset: number): number => {
		bounds(offset, 4);
		return readZipUint32(view, offset);
	};

	let end = -1;
	for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
		if (u32(i) === 0x06054b50 && i + 22 + u16(i + 20) === bytes.length) {
			end = i;
			break;
		}
	}
	if (end < 0) throw makeOpenError(limits, 'Invalid ZIP: missing end of central directory');

	const disk = u16(end + 4);
	const cdDisk = u16(end + 6);
	const diskEntries = u16(end + 8);
	const count = u16(end + 10);
	const centralSize = u32(end + 12);
	const centralStart = u32(end + 16);
	if (
		disk !== 0 ||
		cdDisk !== 0 ||
		diskEntries !== count ||
		count === 0xffff ||
		centralSize === 0xffffffff ||
		centralStart === 0xffffffff
	) {
		return null;
	}
	if (count > maxEntries) {
		throw makeLimitError(
			limits,
			`${label} package exceeds the ${maxEntries} part limit`,
			maxEntries,
			'maxEntries',
			count,
		);
	}
	if (centralStart + centralSize > end) {
		throw makeOpenError(limits, 'Invalid ZIP central directory bounds');
	}

	const entries = new Map<string, ZipArchiveEntry>();
	const order: string[] = [];
	const canonical = new Set<string>();
	const failPath = (_code: string, message: string): never => {
		throw makeLimitError(limits, `${label}: ${message}`, maxEntries, 'partName');
	};

	const inspectExtra = (start: number, length: number, name: string): boolean => {
		const stop = start + length;
		while (start < stop) {
			if (start + 4 > stop) throw makeOpenError(limits, 'Malformed ZIP extra field');
			const id = u16(start);
			const size = u16(start + 2);
			start += 4;
			if (start + size > stop) throw makeOpenError(limits, 'Truncated ZIP extra field');
			if (id === 1 || id === 0x9901) return false;
			if (
				id === 0x7075 &&
				(size < 5 ||
					bytes[start] !== 1 ||
					utf8Fatal.decode(bytes.subarray(start + 5, start + size)) !== name)
			) {
				throw makeLimitError(
					limits,
					`${label}: Unicode path override differs from ZIP name`,
					maxEntries,
					'partName',
				);
			}
			start += size;
		}
		return true;
	};

	let offset = centralStart;
	let total = 0;
	for (let i = 0; i < count; i++) {
		bounds(offset, 46);
		if (u32(offset) !== 0x02014b50) throw makeOpenError(limits, 'Invalid central directory entry');
		const flags = u16(offset + 8);
		const method = u16(offset + 10);
		const crc = u32(offset + 16);
		const compressedSize = u32(offset + 20);
		const uncompressedSize = u32(offset + 24);
		const nameLength = u16(offset + 28);
		const extraLength = u16(offset + 30);
		const commentLength = u16(offset + 32);
		const diskStart = u16(offset + 34);
		const localHeaderOffset = u32(offset + 42);

		if (
			(flags & 1) !== 0 ||
			(method !== 0 && method !== 8) ||
			diskStart !== 0 ||
			compressedSize === 0xffffffff ||
			uncompressedSize === 0xffffffff ||
			localHeaderOffset === 0xffffffff
		) {
			return null;
		}

		bounds(offset + 46, nameLength + extraLength + commentLength);
		const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
		let name: string;
		try {
			name = decodeEntryName(nameBytes, (flags & 0x0800) !== 0);
		} catch {
			throw makeLimitError(limits, `${label}: invalid UTF-8 part name`, maxEntries, 'partName');
		}
		const directory = name.endsWith('/');
		if (!isSafePartName(name)) failPath('UNSAFE_PATH', `Unsafe package path: ${name}`);
		safeZipPath(name, directory, failPath);
		const key = decodeZipPath(name, failPath).replace(/\/$/, '');
		if (entries.has(name) || canonical.has(key)) {
			throw makeLimitError(limits, `${label}: duplicate ZIP path: ${name}`, maxEntries, 'partName');
		}
		canonical.add(key);

		if (!inspectExtra(offset + 46 + nameLength, extraLength, name)) return null;

		if (uncompressedSize > maxEntryBytes) {
			throw makeLimitError(
				limits,
				`${label} part ${name} exceeds the uncompressed part size limit`,
				maxEntryBytes,
				'maxEntryBytes',
				uncompressedSize,
			);
		}
		total += uncompressedSize;
		if (total > maxTotalBytes) {
			throw makeLimitError(
				limits,
				`${label} package exceeds the uncompressed content limit`,
				maxTotalBytes,
				'maxTotalBytes',
				total,
			);
		}
		if (
			limits.maxCompressionRatio !== undefined &&
			uncompressedSize > Math.max(1, compressedSize) * limits.maxCompressionRatio
		) {
			throw makeLimitError(
				limits,
				`${label} part ${name} exceeds the compression ratio limit`,
				maxEntryBytes,
				'maxEntryBytes',
				uncompressedSize,
			);
		}
		if (
			(method === 0 && compressedSize !== uncompressedSize) ||
			(directory && (compressedSize || uncompressedSize))
		) {
			throw makeLimitError(
				limits,
				`${label} part ${name} has an invalid stored size`,
				maxEntryBytes,
				'declaredSize',
				compressedSize,
			);
		}

		bounds(localHeaderOffset, 30);
		const localFlags = u16(localHeaderOffset + 6);
		if (
			u32(localHeaderOffset) !== 0x04034b50 ||
			(localFlags & 1) !== (flags & 1) ||
			u16(localHeaderOffset + 8) !== method ||
			u16(localHeaderOffset + 26) !== nameLength
		) {
			throw makeOpenError(limits, `Local and central ZIP headers differ for ${name}`);
		}
		const localExtraLength = u16(localHeaderOffset + 28);
		bounds(localHeaderOffset + 30, nameLength + localExtraLength);
		for (let k = 0; k < nameLength; k++) {
			if (bytes[localHeaderOffset + 30 + k] !== nameBytes[k]) {
				throw makeOpenError(limits, `Local and central ZIP filenames differ for ${name}`);
			}
		}
		if (!inspectExtra(localHeaderOffset + 30 + nameLength, localExtraLength, name)) return null;

		const hasDescriptor = (flags & 0x0008) !== 0 || (localFlags & 0x0008) !== 0;
		const localCrc = u32(localHeaderOffset + 14);
		const localComp = u32(localHeaderOffset + 18);
		const localSize = u32(localHeaderOffset + 22);
		if (
			(localCrc !== crc && !(hasDescriptor && localCrc === 0)) ||
			(localComp !== compressedSize && !(hasDescriptor && localComp === 0)) ||
			(localSize !== uncompressedSize && !(hasDescriptor && localSize === 0))
		) {
			throw makeOpenError(limits, `Local and central ZIP sizes or CRC differ for ${name}`);
		}

		const dataOffset = localHeaderOffset + 30 + nameLength + localExtraLength;
		if (dataOffset + compressedSize > centralStart) {
			throw makeOpenError(limits, `ZIP entry ${name} overlaps the central directory`);
		}
		const compressedData = bytes.subarray(dataOffset, dataOffset + compressedSize);
		entries.set(name, {
			name,
			nameBytes,
			method,
			flags,
			crc,
			compressedSize,
			uncompressedSize,
			localHeaderOffset,
			dataOffset,
			directory,
			compressedData,
		});
		order.push(name);
		offset += 46 + nameLength + extraLength + commentLength;
	}

	return { entries, order, totalUncompressedBytes: total };
}

/**
 * Inflates one {@link ZipArchiveEntry} (`STORE` or `DEFLATE`) with guarded streaming byte-count
 * enforcement so spoofed headers abort early without allocating unbounded memory.
 */
export function inflateZipEntry(
	entry: ZipArchiveEntry,
	options: InflateZipEntryOptions = {},
): Uint8Array {
	const limits = options.limits;
	const label = limits?.label ?? 'ZIP';
	const maxEntryBytes = limits?.maxEntryBytes ?? DEFAULT_ZIP_LIMITS.maxEntryBytes;
	const maxTotalBytes = limits?.maxTotalBytes ?? DEFAULT_ZIP_LIMITS.maxTotalBytes;
	const alreadyRead = options.alreadyRead ?? 0;
	const declared = entry.uncompressedSize;

	if (declared > maxEntryBytes) {
		throw makeLimitError(
			limits,
			`${label} part ${entry.name} exceeds the uncompressed part size limit`,
			maxEntryBytes,
			'maxEntryBytes',
			declared,
		);
	}
	if (alreadyRead + declared > maxTotalBytes) {
		throw makeLimitError(
			limits,
			`${label} package exceeds the uncompressed content limit`,
			maxTotalBytes,
			'maxTotalBytes',
			alreadyRead + declared,
		);
	}

	if (entry.method === 0) {
		if (entry.compressedData.byteLength !== declared) {
			throw makeLimitError(
				limits,
				`${label} part ${entry.name} stored size differs from declared size`,
				maxEntryBytes,
				'declaredSize',
				entry.compressedData.byteLength,
			);
		}
		if (options.verifyCrc && crc32(entry.compressedData) !== entry.crc) {
			throw new Error(`${label} part ${entry.name} failed CRC-32 verification`);
		}
		return entry.compressedData;
	}

	if (entry.method !== 8) {
		throw new Error(
			`${label} part ${entry.name} uses unsupported compression method ${entry.method}`,
		);
	}

	// Stops as soon as the entry inflates past its declared size, which the checks above keep
	// within the part and running-total limits.
	const out = inflateRawCapped(
		entry.compressedData,
		declared,
		(produced) =>
			makeLimitError(
				limits,
				`${label} part ${entry.name} inflates past its declared size`,
				maxEntryBytes,
				'declaredSize',
				produced,
			),
		{ maxTransientBytes: maxEntryBytes },
	);

	if (options.verifyCrc && crc32(out) !== entry.crc) {
		throw new Error(`${label} part ${entry.name} failed CRC-32 verification`);
	}
	return out;
}

interface EmittedEntry {
	nameBytes: Uint8Array;
	flags: number;
	method: number;
	crc: number;
	compressedSize: number;
	uncompressedSize: number;
	compressedData: Uint8Array;
}

/**
 * Synchronously writes a deterministic ZIP package by copying raw compressed bytes and CRC-32
 * verbatim for every untouched entry from `base`, and compressing only `updates` (`STORE` for
 * already-compressed media and `extraStore`, deterministic `fflate.deflateSync` otherwise).
 */
export function writeZipIncrementalSync(
	base: ZipArchiveIndex | null,
	updates: ReadonlyMap<string, Uint8Array | string>,
	deletes?: ReadonlySet<string>,
	options: WriteZipIncrementalOptions = {},
): Uint8Array {
	const level = options.level ?? 3;
	const { dosTime, dosDate } = encodeDosDateTime(options.date ?? OFFICE_ZIP_DATE);
	const extraStore = options.extraStore;
	const emitted: EmittedEntry[] = [];
	const handled = new Set<string>();

	const buildUpdated = (name: string, payload: Uint8Array | string): EmittedEntry => {
		const nameBytes = utf8Encode.encode(name);
		const raw = typeof payload === 'string' ? utf8Encode.encode(payload) : payload;
		const crc = crc32(raw);
		const store =
			raw.byteLength === 0 ||
			level === 0 ||
			COMPRESSED_MEDIA.test(name) ||
			extraStore?.has(name) === true;
		// Only bytes this function encoded are remembered; a caller's buffer could change later.
		const memo = typeof payload === 'string' ? options.compressedParts : undefined;
		let compressedData: Uint8Array;
		if (store) compressedData = raw;
		else {
			const reused = memo?.lookup(name, raw, crc, level);
			if (reused) {
				compressedData = reused;
			} else {
				const nativeDeflateRaw = nodeZlib()?.deflateRawSync;
				if (nativeDeflateRaw) {
					const out = nativeDeflateRaw(raw, { level });
					compressedData = new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
				} else {
					compressedData = deflateSync(raw, { level });
				}
				memo?.remember(name, raw, crc, level, compressedData);
			}
		}
		return {
			nameBytes,
			flags: hasHighBytes(nameBytes) ? 0x0800 : 0,
			method: store ? 0 : 8,
			crc,
			compressedSize: compressedData.byteLength,
			uncompressedSize: raw.byteLength,
			compressedData,
		};
	};

	if (base) {
		for (let i = 0; i < base.order.length; i++) {
			const name = base.order[i]!;
			if (deletes?.has(name)) continue;
			const updated = updates.get(name);
			if (updated !== undefined) {
				handled.add(name);
				emitted.push(buildUpdated(name, updated));
				continue;
			}
			const entry = base.entries.get(name);
			if (!entry) continue;
			// Clear data-descriptor bit (0x0008) because sizes and CRC are written in the local header.
			const cleanFlags = (entry.flags & ~0x0008) | (hasHighBytes(entry.nameBytes) ? 0x0800 : 0);
			emitted.push({
				nameBytes: entry.nameBytes,
				flags: cleanFlags,
				method: entry.method,
				crc: entry.crc,
				compressedSize: entry.compressedSize,
				uncompressedSize: entry.uncompressedSize,
				compressedData: entry.compressedData,
			});
		}
	}

	for (const [name, payload] of updates) {
		if (handled.has(name) || deletes?.has(name)) continue;
		emitted.push(buildUpdated(name, payload));
	}

	if (emitted.length > 0xffff) {
		throw new RangeError('ZIP64 archives with more than 65,535 entries are not supported');
	}

	let localTotal = 0;
	let cdTotal = 0;
	for (let i = 0; i < emitted.length; i++) {
		const e = emitted[i]!;
		localTotal += 30 + e.nameBytes.byteLength + e.compressedSize;
		cdTotal += 46 + e.nameBytes.byteLength;
	}
	if (localTotal > 0xffffffff || cdTotal > 0xffffffff) {
		throw new RangeError('ZIP64 archives larger than 4 GiB are not supported');
	}

	const out = new Uint8Array(localTotal + cdTotal + 22);
	const view = new DataView(out.buffer);
	const offsets = new Uint32Array(emitted.length);
	let off = 0;

	for (let i = 0; i < emitted.length; i++) {
		const e = emitted[i]!;
		offsets[i] = off;
		view.setUint32(off, 0x04034b50, true);
		view.setUint16(off + 4, 20, true);
		view.setUint16(off + 6, e.flags, true);
		view.setUint16(off + 8, e.method, true);
		view.setUint16(off + 10, dosTime, true);
		view.setUint16(off + 12, dosDate, true);
		view.setUint32(off + 14, e.crc, true);
		view.setUint32(off + 18, e.compressedSize, true);
		view.setUint32(off + 22, e.uncompressedSize, true);
		view.setUint16(off + 26, e.nameBytes.byteLength, true);
		view.setUint16(off + 28, 0, true);
		out.set(e.nameBytes, off + 30);
		off += 30 + e.nameBytes.byteLength;
		out.set(e.compressedData, off);
		off += e.compressedSize;
	}

	const cdStart = off;
	for (let i = 0; i < emitted.length; i++) {
		const e = emitted[i]!;
		view.setUint32(off, 0x02014b50, true);
		view.setUint16(off + 4, 20, true);
		view.setUint16(off + 6, 20, true);
		view.setUint16(off + 8, e.flags, true);
		view.setUint16(off + 10, e.method, true);
		view.setUint16(off + 12, dosTime, true);
		view.setUint16(off + 14, dosDate, true);
		view.setUint32(off + 16, e.crc, true);
		view.setUint32(off + 20, e.compressedSize, true);
		view.setUint32(off + 24, e.uncompressedSize, true);
		view.setUint16(off + 28, e.nameBytes.byteLength, true);
		view.setUint16(off + 30, 0, true);
		view.setUint16(off + 32, 0, true);
		view.setUint16(off + 34, 0, true);
		view.setUint16(off + 36, 0, true);
		view.setUint32(off + 38, 0, true);
		view.setUint32(off + 42, offsets[i]!, true);
		out.set(e.nameBytes, off + 46);
		off += 46 + e.nameBytes.byteLength;
	}

	view.setUint32(off, 0x06054b50, true);
	view.setUint16(off + 4, 0, true);
	view.setUint16(off + 6, 0, true);
	view.setUint16(off + 8, emitted.length, true);
	view.setUint16(off + 10, emitted.length, true);
	view.setUint32(off + 12, cdTotal, true);
	view.setUint32(off + 16, cdStart, true);
	view.setUint16(off + 20, 0, true);
	return out;
}

/** Async wrapper over {@link writeZipIncrementalSync} for callers with async save pipelines. */
export async function writeZipIncremental(
	base: ZipArchiveIndex | null,
	updates: ReadonlyMap<string, Uint8Array | string>,
	deletes?: ReadonlySet<string>,
	options?: WriteZipIncrementalOptions,
): Promise<Uint8Array> {
	return writeZipIncrementalSync(base, updates, deletes, options);
}
