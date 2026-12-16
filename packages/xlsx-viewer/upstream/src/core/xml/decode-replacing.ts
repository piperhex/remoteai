const UTF8_KEEP_BOM = new TextDecoder('utf-8', { ignoreBOM: true });
const UTF16_LE = new TextDecoder('utf-16le');
const UTF16_BE = new TextDecoder('utf-16be');

export function decodeUtf8KeepingBom(bytes: Uint8Array): string {
	return UTF8_KEEP_BOM.decode(bytes);
}

export function decodeUtf16LeReplacing(bytes: Uint8Array): string {
	return UTF16_LE.decode(bytes);
}

export function decodeUtf16BeReplacing(bytes: Uint8Array): string {
	return UTF16_BE.decode(bytes);
}
