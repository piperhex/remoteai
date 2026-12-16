import { sameBytes } from '../../opc/diff-packages';
import { RT } from './ids';
import type { XlsbRecord } from './records';
import { binaryRecord } from './write-record';

export function refuseStyle(): never {
	throw new Error('The binary workbook cannot preserve this cell format.');
}

export const view = (data: Uint8Array) =>
	new DataView(data.buffer, data.byteOffset, data.byteLength);

/** Append before any collection trailer, keeping every original index and
 * every byte of the existing entries. A BrtXF with an unknown complement
 * cannot serve as the basis for a new style. */
export class StylePool {
	readonly items: Uint8Array[] = [];
	readonly extra: Uint8Array[] = [];
	readonly end: number;
	readonly #count: DataView;
	readonly #decorated = new Set<number>();
	readonly #created = new Map<string, number>();

	constructor(
		records: readonly XlsbRecord[],
		begin: number,
		end: number,
		private readonly type: number,
		private readonly limit: number,
	) {
		const start = records.findIndex((record) => record.type === begin);
		const count = records[start]?.data;
		if (
			!count ||
			count.length !== 4 ||
			records.some((record, i) => i !== start && record.type === begin)
		)
			refuseStyle();
		this.#count = view(count);
		let at = start + 1;
		let last: Uint8Array | undefined;
		for (; at < records.length && records[at]!.type !== end; at++) {
			const record = records[at]!;
			if (record.type === type) {
				this.items.push(record.data);
				last = record.data;
			} else if (type === RT.xf) {
				this.#decorated.add(this.items.length - 1);
				last = record.data;
			} else if (this.items.length !== this.#count.getUint32(0, true)) refuseStyle();
		}
		if (
			!last ||
			!this.items.length ||
			at >= records.length ||
			this.items.length !== this.#count.getUint32(0, true)
		)
			refuseStyle();
		this.end = last.byteOffset + last.byteLength;
	}

	template(index: number): Uint8Array {
		const bytes = this.items[index];
		if (!bytes || this.#decorated.has(index) || bytes.length > 128) refuseStyle();
		return bytes.slice();
	}

	append(data: Uint8Array, original: number): number {
		if (sameBytes(data, this.items[original]!)) return original;
		const key = String.fromCharCode(...data);
		const previous = this.#created.get(key);
		if (previous !== undefined) return previous;
		const index = this.items.length + this.extra.length;
		if (index >= this.limit) refuseStyle();
		const record = binaryRecord(this.type, data.length);
		record.bytes.set(data, record.data.byteOffset);
		this.extra.push(record.bytes);
		this.#created.set(key, index);
		this.#count.setUint32(0, index + 1, true);
		return index;
	}
}

export function appendPools(
	original: Uint8Array,
	pools: Pick<StylePool, 'extra' | 'end'>[],
	maxBytes: number,
	remaining: number,
): Uint8Array | undefined {
	let length = original.length;
	for (const pool of pools) {
		remaining -= pool.extra.length;
		for (const bytes of pool.extra) length += bytes.length;
	}
	if (length === original.length) return;
	if (length > maxBytes || remaining < 0) refuseStyle();
	const result = new Uint8Array(length);
	let from = 0;
	let to = 0;
	for (const pool of pools.sort((a, b) => a.end - b.end)) {
		const end = pool.end - original.byteOffset;
		result.set(original.subarray(from, end), to);
		to += end - from;
		from = end;
		for (const bytes of pool.extra) {
			result.set(bytes, to);
			to += bytes.length;
		}
	}
	result.set(original.subarray(from), to);
	return result;
}
