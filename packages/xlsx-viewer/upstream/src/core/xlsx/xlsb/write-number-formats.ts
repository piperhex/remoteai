import type { CellStyle } from '../model';
import { builtinFormatId } from '../numfmt/builtins';
import { RT } from './ids';
import { Cursor, type XlsbRecord } from './records';
import { binaryRecord } from './write-record';
import { writeWide } from './write-rich-string';
import { refuseStyle, view } from './write-style-pool';

/** [MS-XLSB] 2.1.7.50 and 2.4.688. The optional FMTS collection precedes
 * fonts. Custom IDs are independent of record order and must be in 164..382.
 * Keep any IDs referenced by unresolved XFs out of the allocation pool. */
export class BinaryNumberFormats {
	readonly extra: Uint8Array[] = [];
	readonly end: number;
	readonly #codes = new Map<string, number>();
	readonly #reserved = new Set<number>();
	readonly #declared = new Set<number>();
	#count?: DataView;
	#size = 0;

	constructor(records: readonly XlsbRecord[], path: string) {
		const first = records[0];
		if (
			first?.type !== RT.beginStyleSheet ||
			first.data.length ||
			records.at(-1)?.type !== RT.endStyleSheet
		)
			refuseStyle();
		this.end = first.data.byteOffset;
		let at = 1;
		const begin = records[at];
		if (begin?.type === RT.beginFmts) {
			if (begin.data.length !== 4) refuseStyle();
			this.#count = view(begin.data);
			at++;
			// Alternate-content pairs can give a code two interpretations.
			// Never choose one or splice through an extension.
			while (records[at]?.type === RT.fmt) {
				const data = records[at++]!.data;
				const cursor = new Cursor(data, path);
				const id = cursor.u16();
				const code = cursor.wide();
				if (cursor.remaining || this.#declared.has(id)) refuseStyle();
				this.#declared.add(id);
				this.#reserved.add(id);
				this.#codes.set(code, id);
				this.end = data.byteOffset + data.length;
				this.#size++;
			}
			if (
				!this.#size ||
				records[at++]?.type !== RT.endFmts ||
				this.#count.getUint32(0, true) !== this.#size
			)
				refuseStyle();
		}
		for (; at < records.length; at++) {
			const { type, data } = records[at]!;
			if (type === RT.fmt || type === RT.beginFmts || type === RT.endFmts) refuseStyle();
			if (type === RT.xf) {
				if (data.length !== 16) refuseStyle();
				this.#reserved.add(view(data).getUint16(2, true));
			}
		}
	}

	resolve({ numFmt: code, declaredNumFmt }: CellStyle): number {
		const builtin = builtinFormatId(code);
		if (declaredNumFmt === undefined && builtin !== undefined && !this.#declared.has(builtin))
			return builtin;
		const known = this.#codes.get(code);
		if (known !== undefined) return known;
		if (
			!code ||
			code.length > 255 ||
			/\p{Cc}/u.test(code) ||
			this.#size >= 206 ||
			(declaredNumFmt !== undefined && declaredNumFmt !== code)
		)
			refuseStyle();
		let id = 164;
		while (this.#reserved.has(id)) id++;
		if (id > 382) refuseStyle();
		const item = binaryRecord(RT.fmt, 6 + code.length * 2);
		item.data.setUint16(0, id, true);
		writeWide(item.data, 2, code);
		if (!this.#count) {
			const begin = binaryRecord(RT.beginFmts, 4);
			this.#count = begin.data;
			this.extra.push(begin.bytes, item.bytes, binaryRecord(RT.endFmts, 0).bytes);
		} else if (this.extra.length > 0 && !this.#declared.size) {
			this.extra.splice(this.extra.length - 1, 0, item.bytes);
		} else this.extra.push(item.bytes);
		this.#count.setUint32(0, ++this.#size, true);
		this.#reserved.add(id);
		this.#codes.set(code, id);
		return id;
	}
}
