import { XML_UTF16_BE, XML_UTF16_LE, xmlEncodingCode } from './xml-byte-order';

const UTF8 = new TextDecoder('utf-8', { fatal: true });
const UTF16_LE = new TextDecoder('utf-16le', { fatal: true });
const UTF16_BE = new TextDecoder('utf-16be', { fatal: true });

/** Decode XML bytes with the detected byte order. A malformed sequence throws. */
export function decodeXmlBytesStrict(bytes: Uint8Array): string {
	const encoding = xmlEncodingCode(bytes);
	if (encoding === XML_UTF16_LE) return UTF16_LE.decode(bytes);
	if (encoding === XML_UTF16_BE) return UTF16_BE.decode(bytes);
	return UTF8.decode(bytes);
}
