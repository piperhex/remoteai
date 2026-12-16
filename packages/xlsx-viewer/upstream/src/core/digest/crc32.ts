// IEEE 802.3 CRC-32 (the zip, PNG and gzip checksum), slice-by-4 in script and Node's native
// `zlib.crc32` for longer inputs where the runtime has it.
import { nodeZlib } from './node-zlib';

// Slice-by-4 tables (4 KiB) end to end: the classic byte table, then three more that each advance
// a byte one position further.
const T = new Uint32Array(1024);
for (let i = 0; i < 1024; i++) {
	let c = i < 256 ? i : T[i - 256]!;
	if (i < 256) for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	else c = T[c & 0xff]! ^ (c >>> 8);
	T[i] = c;
}

/** Below this many bytes the call into native code costs more than the script loop. */
const NATIVE_MIN_BYTES = 512;

/**
 * The raw CRC-32 register after feeding `bytes` to `crc` (start `0xffffffff`). The checksum is
 * `(crc32(bytes) ^ 0xffffffff) >>> 0`; pass a previous result as `crc` to continue a running one.
 * See {@link ieeeCrc32} for the finished checksum in one call.
 */
export function crc32(bytes: Uint8Array, crc = 0xffffffff): number {
	const fast = bytes.length >= NATIVE_MIN_BYTES ? nodeZlib()?.crc32 : undefined;
	if (fast) return ~fast(bytes, ~crc >>> 0) >>> 0;
	let c = crc,
		i = 0;
	for (const end = bytes.length - 3; i < end; i += 4) {
		c ^= bytes[i]! | (bytes[i + 1]! << 8) | (bytes[i + 2]! << 16) | (bytes[i + 3]! << 24);
		c =
			T[768 + (c & 0xff)]! ^
			T[512 + ((c >>> 8) & 0xff)]! ^
			T[256 + ((c >>> 16) & 0xff)]! ^
			T[c >>> 24]!;
	}
	while (i < bytes.length) c = T[(c ^ bytes[i++]!) & 0xff]! ^ (c >>> 8);
	return c >>> 0;
}

/** The finished IEEE 802.3 CRC-32 checksum of `bytes` (the value zip and PNG headers store). */
export function ieeeCrc32(bytes: Uint8Array): number {
	return ~crc32(bytes) >>> 0;
}
