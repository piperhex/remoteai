import type JSZip from 'jszip';
import { decodeXmlPartText } from '../xml/decode';
import { findRepeatedEntryName } from './zip-names';

/** Default limits for a nested or unspecified package. */
export const DEFAULT_ZIP_LIMITS = {
	maxInputBytes: 100 * 1024 * 1024,
	maxEntries: 10_000,
	maxEntryBytes: 100 * 1024 * 1024,
	maxTotalBytes: 100 * 1024 * 1024,
} as const;

/**
 * The check a package failed: one of the {@link ZipLimits} sizes, `declaredSize` (an entry
 * inflates past the size its header declares) or `partName` (an unsafe part name).
 */
export type ZipLimitKind =
	| 'maxInputBytes'
	| 'maxEntries'
	| 'maxEntryBytes'
	| 'maxTotalBytes'
	| 'declaredSize'
	| 'partName';

/** Size and hygiene limits applied while opening and reading a zip package. */
export interface ZipLimits {
	/** Largest accepted package (compressed bytes). */
	maxInputBytes?: number;
	/** Largest number of zip entries. */
	maxEntries?: number;
	/** Largest inflated size of one entry. */
	maxEntryBytes?: number;
	/** Largest total inflated size of every entry read or declared. */
	maxTotalBytes?: number;
	/**
	 * Compare entry names case-sensitively when looking for repeats (default false, which is what
	 * OPC packages need: names that differ only by ASCII case are the same part). An OpenDocument
	 * package sets it. An exact repeat is rejected either way.
	 */
	caseSensitiveNames?: boolean;
	/** Format name used in error messages, such as `DOCX`. */
	label?: string;
	/**
	 * Builds the error thrown on a violation; defaults to {@link ZipLimitError}. `actual` is the
	 * observed value when there is one (a lower bound for a size found while inflating).
	 */
	createError?: (
		message: string,
		details: { limit: number; kind: ZipLimitKind; actual?: number | undefined },
	) => Error;
	/** Builds the error thrown when the input is not a readable zip; defaults to the reader's. */
	createOpenError?: (cause: unknown) => Error;
}

/** Thrown when a package breaks a size, entry-count or part-name limit. */
export class ZipLimitError extends Error {
	readonly code = 'ZIP_BOMB';
	readonly limit: number;
	/** The check that failed (absent when the error was built without one). */
	readonly kind: ZipLimitKind | undefined;
	/** The observed value, when known (a lower bound for a size found while inflating). */
	readonly actual: number | undefined;
	constructor(
		message: string,
		details: { limit: number; kind?: ZipLimitKind; actual?: number | undefined },
	) {
		super(message);
		this.name = 'ZipLimitError';
		this.limit = details.limit;
		this.kind = details.kind;
		this.actual = details.actual;
	}
}

const mib = (bytes: number): number => Math.round(bytes / 1048576);

/** True when a zip entry name is a safe, relative part name (no traversal, drive or backslash). */
export function isSafePartName(name: string): boolean {
	if (name.includes('\0') || name.includes('\\')) return false;
	if (/^[A-Za-z]:/u.test(name)) return false;
	const body = name.startsWith('/') ? name.slice(1) : name;
	if (body.startsWith('/')) return false;
	return !body.split('/').some((segment) => segment === '..');
}

/** The declared (header) uncompressed size of an entry; attacker-controlled. */
export function declaredEntrySize(entry: JSZip.JSZipObject): number {
	const data = (entry as unknown as { _data?: { uncompressedSize?: unknown } })._data;
	const size = Number(data?.uncompressedSize ?? 0);
	return Number.isFinite(size) && size > 0 ? size : 0;
}

interface InternalStream {
	internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
}

interface Resolved {
	maxEntries: number;
	maxEntryBytes: number;
	maxTotalBytes: number;
	label: string;
	fail: (message: string, limit: number, kind: ZipLimitKind, actual?: number) => Error;
}

function resolveLimits(limits: ZipLimits): Resolved {
	const create = limits.createError;
	return {
		maxEntries: limits.maxEntries ?? DEFAULT_ZIP_LIMITS.maxEntries,
		maxEntryBytes: limits.maxEntryBytes ?? DEFAULT_ZIP_LIMITS.maxEntryBytes,
		maxTotalBytes: limits.maxTotalBytes ?? DEFAULT_ZIP_LIMITS.maxTotalBytes,
		label: limits.label ?? 'ZIP',
		fail: (message, limit, kind, actual) =>
			create
				? create(message, { limit, kind, actual })
				: new ZipLimitError(message, { limit, kind, actual }),
	};
}

const utf8IgnoreBom = new TextDecoder('utf-8', { ignoreBOM: true });
/** Parts that hold XML: `.xml` parts and `.rels` relationship parts. */
const XML_PART_NAME = /\.(?:xml|rels)$/iu;

function inflateEntryResolved(
	entry: JSZip.JSZipObject,
	alreadyRead: number,
	r: Resolved,
): Promise<{ bytes: Uint8Array; owned: boolean }> {
	const declared = declaredEntrySize(entry);
	const stream = (entry as unknown as InternalStream).internalStream('uint8array');
	return new Promise((resolve, reject) => {
		const chunks: Uint8Array[] = [];
		let size = 0;
		let stopped = false;
		const fail = (error: Error): void => {
			if (stopped) return;
			stopped = true;
			chunks.length = 0;
			stream.pause();
			reject(error);
		};
		stream.on('data', (chunk) => {
			if (stopped) {
				stream.pause();
				return;
			}
			size += chunk.byteLength;
			if (size > declared || size > r.maxEntryBytes) {
				fail(
					r.fail(
						`${r.label} part ${entry.name} inflates past its declared size`,
						r.maxEntryBytes,
						size > declared ? 'declaredSize' : 'maxEntryBytes',
						size,
					),
				);
				return;
			}
			if (alreadyRead + size > r.maxTotalBytes) {
				fail(
					r.fail(
						`${r.label} package exceeds the ${mib(r.maxTotalBytes)} MiB uncompressed content limit`,
						r.maxTotalBytes,
						'maxTotalBytes',
						alreadyRead + size,
					),
				);
				return;
			}
			chunks.push(chunk);
		});
		stream.on('error', (error) => fail(error));
		stream.on('end', () => {
			if (stopped) return;
			stopped = true;
			if (chunks.length === 1 && chunks[0]) {
				resolve({ bytes: chunks[0], owned: false });
				return;
			}
			const out = new Uint8Array(size);
			let offset = 0;
			for (let i = 0; i < chunks.length; i++) {
				const chunk = chunks[i]!;
				out.set(chunk, offset);
				offset += chunk.byteLength;
			}
			resolve({ bytes: out, owned: true });
		});
		stream.resume();
	});
}

/**
 * Inflates one entry chunk by chunk, counting the bytes actually produced. Header sizes are
 * attacker-controlled, so the read is rejected as soon as the entry inflates past its declared
 * size or the running total passes the limit, before the rest of the entry is inflated.
 */
export async function inflateEntryGuarded(
	entry: JSZip.JSZipObject,
	alreadyRead: number,
	limits: ZipLimits,
): Promise<Uint8Array> {
	return (await inflateEntryResolved(entry, alreadyRead, resolveLimits(limits))).bytes;
}

/** Inflated chunks a stream may run ahead of its reader before it is paused. */
const AHEAD = 8;

/**
 * The inflated chunks of one entry as they are produced, with the checks of
 * {@link inflateEntryGuarded}: a violation throws from the iteration before more is inflated.
 * Inflating pauses while the reader is behind, and stops when the reader stops early. After a
 * violation no further compressed block is read; the inflater may still finish the current 16 KiB
 * input block, whose output is dropped chunk by chunk rather than kept.
 */
export async function* streamEntryGuarded(
	entry: JSZip.JSZipObject,
	alreadyRead: number,
	limits: ZipLimits,
): AsyncGenerator<Uint8Array, void, undefined> {
	const r = resolveLimits(limits);
	const declared = declaredEntrySize(entry);
	const stream = (entry as unknown as InternalStream).internalStream('uint8array');
	const queue: Uint8Array[] = [];
	let size = 0;
	let ended = false;
	// Set on a violation or once the reader is done: from then on the stream stays paused.
	let stopped = false;
	let failure: Error | undefined;
	let paused = false;
	let wake: (() => void) | undefined;
	const pause = (): void => {
		paused = true;
		stream.pause();
	};
	// JSZip runs a resume on a later turn while a pause is immediate, so a resume asked for before
	// a violation may still restart the stream: every chunk after one is a reason to pause again.
	const resume = (): void => {
		if (!paused || stopped) return;
		paused = false;
		stream.resume();
	};
	const fail = (error: Error): void => {
		failure ??= error;
		stopped = true;
		queue.length = 0;
		pause();
		wake?.();
	};
	stream.on('data', (chunk) => {
		if (stopped) return pause();
		size += chunk.byteLength;
		if (size > declared || size > r.maxEntryBytes)
			return fail(
				r.fail(
					`${r.label} part ${entry.name} inflates past its declared size`,
					r.maxEntryBytes,
					size > declared ? 'declaredSize' : 'maxEntryBytes',
					size,
				),
			);
		if (alreadyRead + size > r.maxTotalBytes)
			return fail(
				r.fail(
					`${r.label} package exceeds the ${mib(r.maxTotalBytes)} MiB uncompressed content limit`,
					r.maxTotalBytes,
					'maxTotalBytes',
					alreadyRead + size,
				),
			);
		queue.push(chunk);
		if (queue.length >= AHEAD) pause();
		wake?.();
	});
	stream.on('error', (error) => fail(error));
	stream.on('end', () => {
		ended = true;
		wake?.();
	});
	stream.resume();
	try {
		for (;;) {
			if (failure) throw failure;
			const chunk = queue.shift();
			if (chunk) {
				if (queue.length < AHEAD / 2) resume();
				yield chunk;
				continue;
			}
			if (ended) return;
			await new Promise<void>((resolve) => {
				wake = resolve;
				resume();
			});
			wake = undefined;
		}
	} finally {
		stopped = true;
		if (!ended) pause();
	}
}

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

/**
 * Validates a loaded zip (entry count, part names, declared sizes) and replaces every entry's
 * `async` so each read inflates through the streaming guard with per-entry and running-total
 * caps. Existing `zip.file(name).async(...)` call sites are therefore protected unchanged.
 */
export function guardZip(zip: JSZip, limits: ZipLimits = {}): JSZip {
	const r = resolveLimits(limits);
	const entries = Object.values(zip.files);
	if (entries.length > r.maxEntries)
		throw r.fail(
			`${r.label} package exceeds the ${r.maxEntries.toLocaleString('en-US')} part limit`,
			r.maxEntries,
			'maxEntries',
			entries.length,
		);
	let declared = 0;
	for (const entry of entries) {
		const original = (entry as unknown as { unsafeOriginalName?: string }).unsafeOriginalName;
		if (!isSafePartName(entry.name) || (original !== undefined && !isSafePartName(original)))
			throw r.fail(`${r.label} package has an unsafe part name`, r.maxEntries, 'partName');
		if (entry.dir) continue;
		const size = declaredEntrySize(entry);
		if (size > r.maxEntryBytes)
			throw r.fail(
				`${r.label} part ${entry.name} exceeds the uncompressed part size limit`,
				r.maxEntryBytes,
				'maxEntryBytes',
				size,
			);
		declared += size;
	}
	if (declared > r.maxTotalBytes)
		throw r.fail(
			`${r.label} package exceeds the ${mib(r.maxTotalBytes)} MiB uncompressed content limit`,
			r.maxTotalBytes,
			'maxTotalBytes',
			declared,
		);
	const produced = new Map<string, number>();
	let total = 0;
	for (const entry of entries) {
		if (entry.dir) continue;
		const inflateOriginal = entry.async.bind(entry) as (
			type: string,
			onUpdate?: unknown,
		) => Promise<unknown>;
		(entry as unknown as { async: unknown }).async = async (type: string, onUpdate?: unknown) => {
			const previous = produced.get(entry.name) ?? 0;
			const { bytes, owned } = await inflateEntryResolved(entry, total - previous, r);
			if (bytes.byteLength > previous) {
				total += bytes.byteLength - previous;
				produced.set(entry.name, bytes.byteLength);
			}
			switch (type) {
				case 'uint8array':
					return bytes;
				case 'string':
				case 'text':
					// An XML part may be UTF-16 (ECMA-376 Part 2): decode it as its first bytes say.
					return XML_PART_NAME.test(entry.name)
						? decodeXmlPartText(bytes)
						: utf8IgnoreBom.decode(bytes);
				case 'arraybuffer':
					return owned && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
						? bytes.buffer
						: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
				case 'base64':
					return toBase64(bytes);
				default:
					return inflateOriginal(type, onUpdate);
			}
		};
	}
	return zip;
}

/**
 * Opens a zip with the input-size cap, then guards it (see {@link guardZip}). This is the one
 * place a package is opened: `scripts/checks/check-zip-open.mjs` refuses any other `loadAsync`.
 */
export async function openZip(
	input: Uint8Array | ArrayBuffer,
	limits: ZipLimits = {},
): Promise<JSZip> {
	const r = resolveLimits(limits);
	const maxInput = limits.maxInputBytes ?? DEFAULT_ZIP_LIMITS.maxInputBytes;
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (bytes.byteLength > maxInput)
		throw r.fail(
			`${r.label} package exceeds the ${mib(maxInput)} MiB compressed input limit`,
			maxInput,
			'maxInputBytes',
			bytes.byteLength,
		);
	let zip: JSZip;
	try {
		// Loaded on first open: a reader that never opens a JSZip package (the zip-archive path)
		// does not pay for evaluating JSZip.
		const { default: Zip } = await import('jszip');
		zip = await Zip.loadAsync(bytes);
	} catch (error) {
		throw limits.createOpenError?.(error) ?? error;
	}
	const repeated = findRepeatedEntryName(
		bytes,
		Object.keys(zip.files),
		limits.caseSensitiveNames ?? false,
	);
	if (repeated !== undefined)
		throw r.fail(`${r.label} package repeats the part name ${repeated}`, 0, 'partName');
	return guardZip(zip, limits);
}
