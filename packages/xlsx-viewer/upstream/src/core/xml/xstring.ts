// The ECMA-376 `ST_Xstring` escape Office uses to keep characters XML cannot carry (`./xml-chars`).
// SpreadsheetML and the document properties keep such a character as `_xHHHH_` (Part 1, 22.9.2.19
// ST_Xstring), and a literal `_x` that would read as an escape as `_x005F_x`; Excel 16 saves both that
// way (`scripts/office/xlsx/record-xlsx-control-chars.ps1`).

// With the u flag a surrogate range matches only unpaired surrogates.
const ENCODE = /[\0-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF\uD800-\uDFFF]|_(?=x[\dA-Fa-f]{4}_)/gu;
const ENCODE_CR = /[\0-\x08\x0B-\x1F\uFFFE\uFFFF\uD800-\uDFFF]|_(?=x[\dA-Fa-f]{4}_)/gu;

const hex = (ch: string) =>
	'_x' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0') + '_';

/**
 * Encodes text as an `ST_Xstring`: characters XML cannot carry become `_xHHHH_`, and an underscore
 * that would read as an escape becomes `_x005F_`. `options.carriageReturn` also encodes CR (cell
 * text does, so a parser cannot normalise it away). Decode with {@link decodeXstring}.
 */
export const encodeXstring = (text: string, options: { carriageReturn?: boolean } = {}): string =>
	text.replace(options.carriageReturn ? ENCODE_CR : ENCODE, hex);

const DECODE = /_x([\da-f]{4})_/gi;

/** Decodes the `_xHHHH_` escapes of an `ST_Xstring` (`_x005F_` is a literal underscore). */
export const decodeXstring = (text: string): string =>
	text.replace(DECODE, (_, code: string) => String.fromCharCode(parseInt(code, 16)));
