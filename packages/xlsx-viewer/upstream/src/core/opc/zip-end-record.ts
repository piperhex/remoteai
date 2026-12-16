/**
 * Locate the last ZIP end-of-central-directory record whose comment reaches the end of the file.
 * A ZIP comment holds at most 65,535 bytes; search only that window plus the 22-byte header.
 * Return -1 when no candidate matches. The caller validates the remaining record fields.
 */
export function locateZipEndRecord(bytes: Uint8Array): number {
	let offset = bytes.length - 22;
	const first = Math.max(0, offset - 65535);
	while (offset >= first) {
		if (
			bytes[offset] === 0x50 &&
			bytes[offset + 1] === 0x4b &&
			bytes[offset + 2] === 0x05 &&
			bytes[offset + 3] === 0x06
		) {
			const remaining = bytes.length - offset - 22;
			if (
				bytes[offset + 20] === remaining % 256 &&
				bytes[offset + 21] === Math.floor(remaining / 256)
			)
				return offset;
		}
		offset--;
	}
	return -1;
}
