// [MS-XLSB] 2.1.7.45, 2.4.231, 2.4.324, 2.4.809. Remap shared references
// before resizing any worksheet record, while the source offsets still apply.
import type JSZip from 'jszip';
import { sha256 } from '../../digest/sha256';
import type { BinaryChange } from '../binary-changes';
import type { Font } from '../model';
import { RT } from './ids';
import { Cursor, readRecords } from './records';
import type { BinaryPackage } from './source';
import { binaryRecord } from './write-record';
import { editedRichString, writeWide } from './write-rich-string';

function refuse(): never {
	throw new Error('The shared text cannot be changed safely in the binary workbook.');
}

export function wideStringRecord(text: string, cell?: Uint8Array): Uint8Array {
	if (text.length > 32767 || /[\uD800-\uDFFF]/u.test(text)) refuse();
	const prefix = cell?.length ?? 1;
	const length = prefix + 4 + text.length * 2;
	const { bytes, data } = binaryRecord(cell ? RT.cellSt : RT.sstItem, length);
	if (cell) bytes.set(cell, data.byteOffset); // Otherwise RichStr flags = 0
	writeWide(data, prefix, text);
	return bytes;
}

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

const richKey = (data: Uint8Array) => 'r' + String.fromCharCode(...sha256(data));

interface StringEdit {
	text: string;
	formatted: BinaryChange['formatted'];
	key?: string;
}

export class SharedStringEdits {
	readonly #edits = new Map<string, Map<number, StringEdit | null>>();
	readonly #affected = new Set<number>();
	#indices?: Map<Font, number>;
	#removed = 0;

	constructor(private readonly fonts: readonly Font[] = []) {}

	private rich(
		raw: Uint8Array,
		part: string,
		text: string,
		expected: NonNullable<BinaryChange['formatted']>,
	) {
		this.#indices ??= new Map(this.fonts.map((font, index) => [font, index]));
		return editedRichString(raw, part, text, expected, this.fonts, this.#indices);
	}

	/** BrtCellRString stores its RichStr after the eight-byte Cell. Keep the
	 * same cell flags and style, without changing any shared string count. */
	inline(part: string, data: Uint8Array, edit: BinaryChange): Uint8Array {
		if (data.length < 13 || typeof edit.value !== 'string') refuse();
		const cell = data.subarray(0, 8);
		const raw = data.subarray(8);
		if (!raw[0]) {
			const cursor = new Cursor(raw, part);
			cursor.skip(1);
			cursor.wide();
			if (cursor.remaining || edit.formatted) refuse();
			return wideStringRecord(edit.value, cell);
		}
		if (!edit.formatted) refuse();
		const rich = this.rich(raw, part, edit.value, edit.formatted);
		if (!rich) return wideStringRecord(edit.value, cell);
		const record = binaryRecord(RT.cellRString, 8 + rich.payload.length);
		record.bytes.set(cell, record.data.byteOffset);
		record.bytes.set(rich.payload, record.data.byteOffset + 8);
		return record.bytes;
	}

	change(
		part: string,
		data: Uint8Array,
		value: string | null,
		formatted?: BinaryChange['formatted'],
	): void {
		if (data.length !== 12) refuse();
		const edits = this.#edits.get(part) ?? new Map<number, StringEdit | null>();
		if (value === null) this.#removed++;
		edits.set(data.byteOffset, value === null ? null : { text: value, formatted });
		this.#affected.add(view(data).getUint32(8, true));
		this.#edits.set(part, edits);
	}

	async apply(zip: JSZip, source: BinaryPackage, changed: Map<string, Uint8Array>): Promise<void> {
		if (!this.#edits.size) return;
		const { strings: path, worksheets, limits } = source;
		if (!path || changed.has(path) || source.main === path) refuse();
		const bytes = await zip.file(path)?.async('uint8array');
		if (!bytes) refuse();
		const records = readRecords(bytes, path, limits.maxXmlElements);
		const first = records[0];
		if (
			first?.type !== RT.beginSst ||
			first.data.length !== 8 ||
			records.at(-1)?.type !== RT.endSst
		)
			refuse();
		const total = view(first.data).getUint32(0, true);
		const count = view(first.data).getUint32(4, true);
		// Do not renumber an index referenced by an unknown future-record extension.
		if (count + 2 !== records.length) refuse();
		const kept = new Set<number>();
		const wanted = new Map<string, string | Uint8Array>();
		let addedBytes = 0;
		const prepare = (index: number, edit: StringEdit | null) => {
			const record = records[index + 1];
			if (!record || record.type !== RT.sstItem) refuse();
			if (!edit || !edit.formatted) {
				if (record.data[0] !== 0) refuse();
				const cursor = new Cursor(record.data, path);
				cursor.skip(1);
				cursor.wide();
				if (cursor.remaining) refuse();
				if (!edit) return;
			}
			const rich = edit.formatted && this.rich(record.data, path, edit.text, edit.formatted);
			const key = rich ? richKey(rich.payload) : 's' + edit.text;
			edit.key = key;
			if (wanted.has(key)) return;
			addedBytes += rich?.bytes.length ?? edit.text.length * 2;
			if (addedBytes > limits.maxPartBytes) refuse();
			wanted.set(key, rich?.bytes ?? edit.text);
		};
		let references = 0;
		const visit = async (write?: (index: number, text?: string) => number) => {
			for (const sheet of worksheets.values()) {
				const original = changed.get(sheet) ?? (await zip.file(sheet)?.async('uint8array'));
				if (!original) refuse();
				const edits = this.#edits.get(sheet);
				let copy = changed.get(sheet);
				for (const { type, data } of readRecords(original, sheet, limits.maxXmlElements)) {
					if (type !== RT.cellIsst) continue;
					if (data.length !== 12) refuse();
					const index = view(data).getUint32(8, true);
					if (index >= count) refuse();
					const offset = data.byteOffset - original.byteOffset;
					const edit = edits?.get(offset);
					if (!write) {
						references++;
						if (edit !== undefined) prepare(index, edit);
						else if (this.#affected.has(index)) kept.add(index);
						continue;
					}
					if (edit === null) continue;
					const replacement = write(index, edit ? (edit.key ?? refuse()) : undefined);
					if (replacement !== index) {
						copy ??= Uint8Array.from(original);
						view(copy).setUint32(offset + 8, replacement, true);
					}
				}
				if (copy) changed.set(sheet, copy);
			}
		};
		await visit();
		if (references !== total || this.#removed > total) refuse();
		const indices = new Map<string, number>();
		const remap = new Uint32Array(count);
		const chunks: Uint8Array[] = [];
		let offset = first.data.byteOffset + first.data.length - bytes.byteOffset;
		const header = Uint8Array.from(bytes.subarray(0, offset));
		let length = offset;
		for (let index = 0; index < count; index++) {
			const record = records[index + 1]!;
			if (record.type !== RT.sstItem) refuse();
			const end = record.data.byteOffset + record.data.length - bytes.byteOffset;
			const cursor = new Cursor(record.data, path);
			const plain = cursor.u8() === 0;
			if (!this.#affected.has(index) || kept.has(index)) {
				remap[index] = chunks.length;
				if (plain) {
					const key = 's' + cursor.wide();
					if (!cursor.remaining && wanted.has(key)) indices.set(key, chunks.length);
				} else {
					const key = richKey(record.data);
					if (wanted.has(key)) indices.set(key, chunks.length);
				}
				chunks.push(bytes.subarray(offset, end));
				length += end - offset;
			}
			offset = end;
		}
		for (const [key, value] of wanted) {
			if (indices.has(key)) continue;
			const chunk = typeof value === 'string' ? wideStringRecord(value) : value;
			if (length + chunk.length > limits.maxPartBytes) refuse();
			indices.set(key, chunks.length);
			chunks.push(chunk);
			length += chunk.length;
		}
		const tail = bytes.subarray(offset);
		if (length + tail.length > limits.maxPartBytes || chunks.length + 2 > limits.maxXmlElements)
			refuse();
		view(header).setUint32(header.length - 8, total - this.#removed, true);
		view(header).setUint32(header.length - 4, chunks.length, true);
		const result = new Uint8Array(length + tail.length);
		result.set(header);
		offset = header.length;
		for (const chunk of chunks) {
			result.set(chunk, offset);
			offset += chunk.length;
		}
		result.set(tail, offset);
		await visit((index, text) =>
			text === undefined ? remap[index]! : (indices.get(text) ?? refuse()),
		);
		changed.set(path, result);
	}
}
