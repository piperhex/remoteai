const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/** Decode a UTF-8 ZIP name window. Callers check the record bounds and validate the path. */
export function decodeZipEntryName(bytes: Uint8Array, start: number, end: number): string {
	return utf8.decode(bytes.subarray(start, end));
}
