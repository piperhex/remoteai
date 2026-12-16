import type JSZip from 'jszip';
import { equalByteSlices } from './byte-equality';
import {
	indexZipArchive,
	writeZipIncrementalSync,
	type WriteZipIncrementalOptions,
	type ZipArchiveIndex,
	type ZipArchiveLimits,
} from './zip-archive';
import { declaredEntrySize } from './zip-limits';

// Container, image and font formats that already compress their payloads. Keep formats such as
// SVG, TIFF, WAV, TTF and obfuscated OpenType on the usual ZIP compression path.
export const COMPRESSED_MEDIA =
	/\.(?:png|jpe?g|gif|webp|mp[34]|m4[av]|aac|ogg|opus|webm|woff2?)$/iu;

/** Keep loaded DEFLATE streams and use STORE for already compressed media added to a package. */
export function keepCompressedMedia(zip: JSZip): void {
	for (const entry of Object.values(zip.files)) {
		if (entry.dir || entry.options.compression || !COMPRESSED_MEDIA.test(entry.name)) continue;
		// JSZip exposes the requested compression setting on an entry, but leaves it unset on load.
		// Its CompressedObject keeps the original ZIP method as two little-endian bytes.
		const data = '_data' in entry ? entry._data : undefined;
		if (typeof data === 'object' && data && 'compression' in data) {
			const method = data.compression;
			if (
				typeof method !== 'object' ||
				!method ||
				!('magic' in method) ||
				method.magic !== '\0\0' ||
				!('compressedSize' in data) ||
				!('uncompressedSize' in data) ||
				data.compressedSize !== data.uncompressedSize
			)
				continue;
		}
		entry.options.compression = 'STORE';
	}
}

/** Keep the original entry when serializing it would emit exactly the same UTF-8 text. */
export function writeZipText(
	zip: JSZip,
	path: string,
	text: string,
	previousText: string | undefined,
): void {
	// A decoder may produce U+FFFD from malformed bytes. Equality after a lossy decode does not
	// prove equality with the bytes JSZip would write.
	if (text !== previousText || text.includes('\uFFFD')) zip.file(path, text);
}

/** Keep an opaque source part if the model still has the same bytes. */
export async function writeZipBytes(zip: JSZip, path: string, bytes: Uint8Array): Promise<void> {
	const entry = zip.file(path);
	if (entry) {
		const declared = declaredEntrySize(entry);
		if (declared === 0 || declared === bytes.length) {
			const existing = await entry.async('uint8array');
			// A stored entry can expose a view into the archive. A caller may have edited that
			// shared buffer in place, so JSZip must recalculate the entry's checksum.
			if (existing.buffer !== bytes.buffer && equalByteSlices(existing, bytes)) return;
		}
	}
	zip.file(path, bytes);
}

/** Snapshot of a JSZip instance's initial entries for incremental passthrough saves. */
export interface ZipSaveSnapshot {
	readonly base: ZipArchiveIndex;
	readonly entries: ReadonlyMap<string, JSZip.JSZipObject>;
}

/**
 * Indexes `sourceBytes` for incremental save passthrough, returning `null` when the archive uses
 * ZIP64, encryption, unsupported compression methods, or non-standard headers that JSZip accepts
 * so the caller can fall back to JSZip without failing a save.
 */
export function tryIndexZipArchive(
	sourceBytes: Uint8Array,
	limits?: ZipArchiveLimits,
): ZipArchiveIndex | null {
	try {
		return indexZipArchive(sourceBytes, limits);
	} catch {
		return null;
	}
}

/**
 * Snapshots the initial `JSZipObject` references of `zip` against `base` (or indexes `sourceBytes`)
 * so {@link generateZipIncremental} can copy untouched entries verbatim as raw compressed bytes.
 * Returns `null` when `base` is unavailable (caller falls back to JSZip).
 */
export function snapshotZipForIncrementalSave(
	zip: JSZip,
	source: Uint8Array | ZipArchiveIndex | null,
	limits?: ZipArchiveLimits,
): ZipSaveSnapshot | null {
	const base = source instanceof Uint8Array ? tryIndexZipArchive(source, limits) : source;
	if (!base) return null;
	const entries = new Map<string, JSZip.JSZipObject>();
	for (const [name, entry] of Object.entries(zip.files)) {
		entries.set(name, entry);
	}
	return { base, entries };
}

/**
 * Emits `zip` via {@link writeZipIncrementalSync} when `snapshot` is available (copying untouched
 * entries verbatim as raw compressed bytes + CRC-32) or when `snapshot` is `undefined` (newly
 * created package with no base archive). Falls back to `zip.generateAsync` when `snapshot` is
 * `null` (ZIP64, encrypted, or unsupported base archive).
 */
export async function generateZipIncremental(
	zip: JSZip,
	snapshot: ZipSaveSnapshot | null | undefined,
	options: WriteZipIncrementalOptions = {},
): Promise<Uint8Array> {
	if (snapshot === null) {
		return zip.generateAsync({
			type: 'uint8array',
			compression: 'DEFLATE',
			compressionOptions: { level: options.level ?? 6 },
		});
	}

	const updates = new Map<string, Uint8Array>();
	const deletes = snapshot ? new Set<string>() : undefined;
	let extraStore: Set<string> | undefined = options.extraStore
		? new Set(options.extraStore)
		: undefined;

	if (snapshot) {
		for (const name of snapshot.base.order) {
			if (!Object.prototype.hasOwnProperty.call(zip.files, name)) {
				deletes!.add(name);
			}
		}
	}

	const pendingReads: Promise<void>[] = [];
	for (const [name, entry] of Object.entries(zip.files)) {
		if (entry.dir) continue;
		const baseEntry = snapshot?.base.entries.get(name);
		if (
			baseEntry &&
			snapshot!.entries.get(name) === entry &&
			(baseEntry.method !== 0 ||
				baseEntry.uncompressedSize === 0 ||
				COMPRESSED_MEDIA.test(name) ||
				entry.options.compression === 'STORE')
		) {
			continue;
		}
		if (entry.options.compression === 'STORE') {
			extraStore ??= new Set<string>();
			extraStore.add(name);
		}
		pendingReads.push(
			entry.async('uint8array').then((bytes) => {
				updates.set(name, bytes);
			}),
		);
	}
	if (pendingReads.length > 0) {
		await Promise.all(pendingReads);
	}

	return writeZipIncrementalSync(snapshot?.base ?? null, updates, deletes, {
		...options,
		...(extraStore ? { extraStore } : {}),
	});
}
