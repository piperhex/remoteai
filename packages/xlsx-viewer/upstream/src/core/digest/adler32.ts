/** The RFC 1950 Adler-32 checksum of a byte sequence. */
export function adler32(bytes: Uint8Array): number {
	const modulus = 65521;
	let a = 1;
	let b = 0;
	for (let start = 0; start < bytes.length; start += 5552) {
		const end = Math.min(start + 5552, bytes.length);
		for (let index = start; index < end; index++) {
			a += bytes[index]!;
			b += a;
		}
		a %= modulus;
		b %= modulus;
	}
	return ((b << 16) | a) >>> 0;
}
