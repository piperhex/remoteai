// Raw DEFLATE (RFC 1951) inflation that stops as soon as the output passes a cap, so a zip entry
// whose header understates its size is refused before the rest of it is inflated.
import { Inflate } from 'fflate';
import { nodeZlib } from '../digest/node-zlib';

/** The largest output one DEFLATE input byte can produce (258-byte matches in 2 bits, rounded). */
const WORST_DEFLATE_RATIO = 1032;

/** Options for {@link inflateRawCapped}. */
export interface InflateRawCappedOptions {
	/**
	 * Bytes one step of the script inflater may produce even for a hostile stream (default
	 * 100 MiB). The input is fed in slices small enough that one slice at the worst DEFLATE ratio
	 * stays under it, so an understated entry is refused after at most that much work.
	 */
	maxTransientBytes?: number;
	/** Use the script inflater even where native zlib exists (tests). */
	scriptOnly?: boolean;
}

/** Bytes of input fed per step: small for small entries, larger where a step's output is allowed. */
export function inflateSliceBytes(cap: number, maxTransientBytes: number): number {
	const allowed = Math.max(4096, Math.floor(maxTransientBytes / (2 * WORST_DEFLATE_RATIO)));
	return Math.min(allowed, Math.max(512, Math.ceil(cap / 4)));
}

/** A short native result can sit in Node's shared pool: give callers a plain buffer of their own. */
const plain = (out: Uint8Array): Uint8Array =>
	out.byteOffset || out.buffer.byteLength !== out.byteLength
		? new Uint8Array(out)
		: new Uint8Array(out.buffer);

/**
 * Inflates raw DEFLATE `data`, throwing `overflow(produced)` as soon as more than `cap` bytes come
 * out (`produced` is a lower bound). Uses Node's native zlib where the runtime exposes it through
 * `process.getBuiltinModule` (its `maxOutputLength` stops the inflater at the cap), and `fflate` in
 * bounded input slices everywhere else.
 */
export function inflateRawCapped(
	data: Uint8Array,
	cap: number,
	overflow: (produced: number) => Error,
	options: InflateRawCappedOptions = {},
): Uint8Array {
	const fast = options.scriptOnly ? undefined : nodeZlib()?.inflateRawSync;
	if (fast) {
		let out: Uint8Array;
		try {
			out = fast(data, { maxOutputLength: Math.max(1, cap) });
		} catch (error) {
			if ((error as { code?: unknown } | null)?.code === 'ERR_BUFFER_TOO_LARGE')
				throw overflow(cap + 1);
			throw error;
		}
		if (out.byteLength > cap) throw overflow(out.byteLength);
		return plain(out);
	}

	const chunks: Uint8Array[] = [];
	let size = 0;
	const inflater = new Inflate();
	inflater.ondata = (chunk) => {
		size += chunk.byteLength;
		if (size > cap) {
			chunks.length = 0;
			throw overflow(size);
		}
		chunks.push(chunk);
	};
	if (data.byteLength === 0) inflater.push(data, true);
	else {
		const step = inflateSliceBytes(cap, options.maxTransientBytes ?? 100 * 1024 * 1024);
		for (let pos = 0; pos < data.byteLength; pos += step) {
			const end = Math.min(pos + step, data.byteLength);
			inflater.push(data.subarray(pos, end), end >= data.byteLength);
		}
	}
	if (chunks.length === 0) return new Uint8Array(0);
	if (chunks.length === 1) return chunks[0]!;
	const out = new Uint8Array(size);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}
