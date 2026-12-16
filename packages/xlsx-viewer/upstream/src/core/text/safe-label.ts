// Text from an untrusted source (a host directory, a collaborator, a file) that ends up in a
// visible label: the characters that make a name read differently from what it is (characters XML
// 1.0 cannot carry are `xml/xstring.ts`); DOM-free. The patterns are built from escaped strings so no
// formatter rewrites the escapes into raw (invisible) characters.

const LONE_SURROGATE = new RegExp(
	'[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]',
	'gu',
);
// C0 and C1 controls, line and paragraph separators, bidi embeddings, overrides and isolates.
const UNSAFE_LABEL = new RegExp(
	'[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFFFE\uFFFF]',
	'gu',
);

/** A one-line label (a person's name or account id): controls, line breaks and bidi overrides removed. */
export function stripUnsafeLabel(text: string): string {
	return text.replace(UNSAFE_LABEL, '').replace(LONE_SURROGATE, '');
}
