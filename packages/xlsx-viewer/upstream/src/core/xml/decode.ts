import {
	decodeUtf16BeReplacing,
	decodeUtf16LeReplacing,
	decodeUtf8KeepingBom,
} from './decode-replacing';
import { decodeXmlBytesStrict } from './decode-strict';
import { XML_UTF16_BE, XML_UTF16_LE, xmlEncodingCode } from './xml-byte-order';

/**
 * The text of an XML part's bytes. ECMA-376 Part 2 lets a part be UTF-8 or UTF-16 (either byte
 * order); the byte order mark, or the first character `<` when there is none, tells them apart
 * (XML 1.0, appendix F.1).
 */
export function xmlEncodingOf(bytes: Uint8Array): 'utf-8' | 'utf-16le' | 'utf-16be' {
	const encoding = xmlEncodingCode(bytes);
	if (encoding === XML_UTF16_LE) return 'utf-16le';
	if (encoding === XML_UTF16_BE) return 'utf-16be';
	return 'utf-8';
}

const UTF8_STRIP_BOM = new TextDecoder('utf-8');

/**
 * {@link xmlEncodingOf} applied: the decoded text, without its byte order mark. Malformed bytes
 * throw unless `fatal` is false, when they read as U+FFFD (as a lenient loader wants).
 */
export function decodeXmlBytes(
	bytes: Uint8Array,
	{ fatal = true }: { fatal?: boolean } = {},
): string {
	if (fatal) return decodeXmlBytesStrict(bytes);
	const encoding = xmlEncodingOf(bytes);
	if (encoding === 'utf-16le') return decodeUtf16LeReplacing(bytes);
	if (encoding === 'utf-16be') return decodeUtf16BeReplacing(bytes);
	return UTF8_STRIP_BOM.decode(bytes);
}

/** How many leading characters of a UTF-16 part are searched for its XML declaration. */
const DECLARATION_WINDOW = 1024;

/**
 * The text of a package XML part, as a loader keeps it and later writes it back as UTF-8. A
 * UTF-8 part decodes as UTF-8 with its byte order mark kept (malformed bytes read as U+FFFD). A
 * UTF-16 part ({@link xmlEncodingOf}) decodes as UTF-16, and the encoding its XML declaration
 * names is rewritten to `UTF-8`: the text is saved as UTF-8, and a declaration that still named
 * UTF-16 would make the saved part malformed.
 */
export function decodeXmlPartText(bytes: Uint8Array, fatal = false): string {
	const encoding = xmlEncodingOf(bytes);
	if (encoding === 'utf-8')
		return fatal ? decodeXmlBytesStrict(bytes) : decodeUtf8KeepingBom(bytes);
	const text = decodeXmlBytes(bytes, { fatal });
	// Only a declaration at the very start names the encoding, so the rewrite reads a bounded
	// prefix: a regular expression over a long malformed prolog would be slow.
	const head = text.slice(0, DECLARATION_WINDOW);
	const fixed = head.replace(
		/^(\s*<\?xml\b[^>]*?\bencoding\s*=\s*)(["'])utf-16(?:le|be)?\2/iu,
		'$1$2UTF-8$2',
	);
	return fixed === head ? text : fixed + text.slice(DECLARATION_WINDOW);
}
