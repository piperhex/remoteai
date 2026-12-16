export const XML_UTF8 = 0;
export const XML_UTF16_LE = 1;
export const XML_UTF16_BE = 2;

/** Detect XML byte order from the BOM or the first two bytes of an opening '<'. */
export function xmlEncodingCode(bytes: Uint8Array): number {
	const [first, second] = bytes;
	if ((first === 0xff && second === 0xfe) || (first === 0x3c && second === 0)) return XML_UTF16_LE;
	if ((first === 0xfe && second === 0xff) || (first === 0 && second === 0x3c)) return XML_UTF16_BE;
	return XML_UTF8;
}
