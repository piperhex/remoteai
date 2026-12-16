// [MS-XLSB] RichStr (2.5.122) and PhRun (2.5.103) occur in shared and inline strings.
import type { Font, PhoneticText, RichTextRun } from '../model';
import { PHONETIC_ALIGNMENTS, PHONETIC_TYPES } from '../phonetic';
import { RT } from './ids';
import { Cursor, readRecords, XlsbError } from './records';

export interface XlsbString {
	text: string;
	runs?: RichTextRun[];
	phonetic?: PhoneticText;
	phoneticLoss?: true;
	/** The display fallback cannot reproduce this string's source formatting. */
	formattingLoss?: true;
}

/** A PhRun ends at the next reading offset, independently of its base character count. */
function readGuides(cursor: Cursor, out: XlsbString, fonts: readonly Font[]): void {
	const reading = cursor.wide();
	const count = cursor.u32();
	if (!reading && !count) return;
	if (!count || count > 0x7fff || count * 10 > cursor.remaining) {
		out.phoneticLoss = true;
		return;
	}
	const runs: PhoneticText['runs'] = [];
	let previous = -1;
	let fontId = -1;
	let flags = -1;
	for (let i = 0; i < count; i++) {
		const start = cursor.u16();
		const sb = cursor.u16();
		const eb = sb + cursor.u16();
		const font = cursor.u16();
		const raw = cursor.u16();
		const options = raw & 15;
		if (raw !== options) out.formattingLoss = true;
		const last = runs.at(-1);
		if (
			start <= previous ||
			start >= reading.length ||
			(!last && start !== 0) ||
			sb < (last?.eb ?? 0) ||
			sb >= eb ||
			eb > out.text.length ||
			/[\uDC00-\uDFFF]/.test(reading.charAt(start) + out.text.charAt(sb) + out.text.charAt(eb))
		) {
			out.phoneticLoss = true;
			return;
		}
		if (last) {
			last.text = reading.slice(previous, start);
			// SpreadsheetML has a single phoneticPr for the entire string.
			if (fontId !== font || flags !== options) out.phoneticLoss = true;
		} else {
			fontId = font;
			flags = options;
		}
		runs.push({ sb, eb, text: '' });
		previous = start;
	}
	runs[runs.length - 1]!.text = reading.slice(previous);
	if (!fonts[fontId]) out.phoneticLoss = true;
	out.phonetic = {
		runs,
		properties: {
			fontId: fonts[fontId] ? fontId : 0,
			type: PHONETIC_TYPES[flags & 3]!,
			alignment: PHONETIC_ALIGNMENTS[flags >> 2]!,
		},
	};
}

/** `RichStr`: flags, the text, then formatting runs (`StrRun`: start and font index). */
export function readRichStr(cursor: Cursor, fonts: readonly Font[]): XlsbString {
	const flags = cursor.u8();
	const text = cursor.wide();
	const out: XlsbString = { text };
	if (flags & ~3) out.formattingLoss = true;
	if (flags & 0x01) readFormatting(cursor, out, fonts);
	if (flags & 0x02) {
		try {
			readGuides(cursor, out, fonts);
		} catch (error) {
			if (!(error instanceof XlsbError)) throw error;
			out.phoneticLoss = true;
		}
	}
	return out;
}

function readFormatting(cursor: Cursor, out: XlsbString, fonts: readonly Font[]): void {
	const { text } = out;
	const count = cursor.u32();
	if (count * 4 > cursor.remaining) cursor.skip(cursor.remaining + 1);
	if (!count || count > 0x7fff) out.formattingLoss = true;
	const starts: { at: number; font: number }[] = [];
	for (let i = 0; i < count; i++) starts.push({ at: cursor.u16(), font: cursor.u16() });
	const runs: RichTextRun[] = [];
	const first = starts[0]?.at ?? text.length;
	if (first > 0) runs.push({ text: text.slice(0, Math.min(first, text.length)) });
	starts.forEach((start, i) => {
		const end = Math.min(starts[i + 1]?.at ?? text.length, text.length);
		const font = fonts[start.font];
		if (!font || start.at >= end || /[\uDC00-\uDFFF]/.test(text.charAt(start.at)))
			out.formattingLoss = true;
		if (start.at >= end) return;
		runs.push(
			font ? { text: text.slice(start.at, end), font } : { text: text.slice(start.at, end) },
		);
	});
	if (runs.length > 1 || runs[0]?.font) out.runs = runs;
}

/** Reads `xl/sharedStrings.bin`. */
export function readSharedStrings(
	bytes: Uint8Array | undefined,
	part: string,
	maxRecords: number,
	fonts: readonly Font[],
): XlsbString[] {
	if (!bytes) return [];
	const strings: XlsbString[] = [];
	for (const record of readRecords(bytes, part, maxRecords))
		if (record.type === RT.sstItem) strings.push(readRichStr(new Cursor(record.data, part), fonts));
	return strings;
}
