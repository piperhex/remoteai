const NON_LF_LINE_ENDS = /[\r\u0085\u2028]/u;
const XML_1_1 = /^<\?xml[\t\n\r ]+version[\t\n\r ]*=[\t\n\r ]*(?:"1\.1"|'1\.1')/u;

/** Normalize physical line ends according to the declared XML version (W3C section 2.11). */
export function normalizeXmlLineEndings(xml: string): string {
	if (!NON_LF_LINE_ENDS.test(xml)) return xml;
	if (XML_1_1.test(xml)) return xml.replace(/\r[\n\u0085]|[\r\u0085\u2028]/gu, '\n');
	return xml.replace(/\r\n?/gu, '\n');
}
