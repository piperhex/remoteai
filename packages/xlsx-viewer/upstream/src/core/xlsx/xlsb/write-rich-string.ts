import { deepEqual } from '../../opc/model-equality';
import type { BinaryChange } from '../binary-changes';
import { editedFormatting } from '../edit/formatted-text';
import type { Font } from '../model';
import { PHONETIC_ALIGNMENTS, PHONETIC_TYPES } from '../phonetic';
import { RT } from './ids';
import { Cursor } from './records';
import { readRichStr } from './strings';
import { binaryRecord } from './write-record';

function refuse(): never {
	throw new Error(
		'The binary string edit would change unsupported formatting or pronunciation guides.',
	);
}

/** Write an XLWideString and return the next field offset. */
export function writeWide(data: DataView, offset: number, text: string): number {
	if (text.length > 0x7fff || /[\uD800-\uDFFF]/u.test(text)) refuse();
	data.setUint32(offset, text.length, true);
	for (let i = 0; i < text.length; i++)
		data.setUint16(offset + 4 + 2 * i, text.charCodeAt(i), true);
	return offset + 4 + text.length * 2;
}

/** [MS-XLSB] 2.5.122. Reuse the editor's run-boundary rules on the original
 * string, keeping the original font indexes even for identical-looking fonts.
 * A paste carrying unrelated formatting cannot be represented this way. */
export function editedRichString(
	raw: Uint8Array,
	part: string,
	text: string,
	expected: NonNullable<BinaryChange['formatted']>,
	fonts: readonly Font[],
	indices: ReadonlyMap<Font, number>,
) {
	const cursor = new Cursor(raw, part);
	const old = readRichStr(cursor, fonts);
	if (
		cursor.remaining ||
		old.phoneticLoss ||
		old.formattingLoss ||
		!old.text ||
		!raw[0] ||
		raw[0] > 3 ||
		text.length > 0x7fff
	)
		refuse();
	const formatting = editedFormatting(
		{ ...(old.runs && { richText: old.runs }), ...(old.phonetic && { phonetic: old.phonetic }) },
		old.text,
		text,
	);
	if (!deepEqual(formatting, expected)) refuse();
	const runs: [number, number][] = [];
	let start = 0;
	for (const run of formatting.richText ?? []) {
		const font = run.font && indices.get(run.font);
		if (
			!run.text ||
			(font === undefined && (start || run.font)) ||
			/[\uDC00-\uDFFF]/.test(text.charAt(start))
		)
			refuse();
		if (font !== undefined) runs.push([start, font]);
		start += run.text.length;
	}
	const guides = formatting.phonetic?.runs ?? [];
	if (runs.length > 0x7fff || guides.length > 0x7fff) refuse();
	if (!runs.length && !guides.length) return;
	const reading = guides.map((run) => run.text).join('');
	const size =
		5 +
		text.length * 2 +
		(runs.length ? 4 + runs.length * 4 : 0) +
		(guides.length ? 8 + reading.length * 2 + guides.length * 10 : 0);
	const { data, bytes } = binaryRecord(RT.sstItem, size);
	data.setUint8(0, (runs.length ? 1 : 0) | (guides.length ? 2 : 0));
	let at = writeWide(data, 1, text);
	if (runs.length) {
		data.setUint32(at, runs.length, true);
		at += 4;
		for (const [offset, font] of runs) {
			data.setUint16(at, offset, true);
			data.setUint16(at + 2, font, true);
			at += 4;
		}
	}
	if (guides.length) {
		const props = formatting.phonetic?.properties;
		if (!props?.type || !props.alignment || props.fontId === undefined || !fonts[props.fontId])
			refuse();
		const flags =
			PHONETIC_TYPES.indexOf(props.type) | (PHONETIC_ALIGNMENTS.indexOf(props.alignment) << 2);
		if (flags < 0) refuse();
		at = writeWide(data, at, reading);
		data.setUint32(at, guides.length, true);
		at += 4;
		let offset = 0;
		for (const guide of guides) {
			data.setUint16(at, offset, true);
			data.setUint16(at + 2, guide.sb, true);
			data.setUint16(at + 4, guide.eb - guide.sb, true);
			data.setUint16(at + 6, props.fontId, true);
			data.setUint16(at + 8, flags, true);
			at += 10;
			offset += guide.text.length;
		}
	}
	return { bytes, payload: bytes.subarray(data.byteOffset) };
}
