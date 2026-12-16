import { RT } from './ids';
import type { XlsbRecord } from './records';
import { binaryRecord, cellRecord } from './write-record';

/** [MS-XLSB] 2.4.702, 2.4.791 and 2.4.876. The sheet default is the
 * descent of Normal at 100% zoom. New rows inherit that metric and the
 * version envelope used by the other rows in this sheet. */
export class RowDescent {
	readonly #normal: Uint8Array | undefined;
	readonly #records: readonly XlsbRecord[];
	readonly #sample: number;
	readonly #wrappers: number;
	readonly #position: 'before' | 'after' | undefined;
	#template?: Uint8Array;

	constructor(records: readonly XlsbRecord[]) {
		this.#records = records;
		this.#normal = records.find((record) => record.type === RT.wsFmtInfoEx14)?.data;
		const index = records.findIndex((record) => record.type === RT.rowDescent);
		this.#sample = index;
		this.#wrappers =
			index > 0 && records[index - 1]?.type === RT.acBegin && records[index + 1]?.type === RT.acEnd
				? 1
				: 0;
		if (index < 0) return;
		const previous = records[index - this.#wrappers - 1]?.type;
		const next = records[index + this.#wrappers + 1]?.type;
		if (previous === RT.rowHdr && next !== undefined && cellRecord(next)) this.#position = 'before';
		else if (next === RT.rowHdr || next === RT.endSheetData) this.#position = 'after';
	}

	/** Insert cells before a trailing descent, or after a leading descent.
	 * Never split an alternate-content block to insert a cell. */
	boundary(index: number): 'first' | 'last' | undefined {
		if (!this.#position) return;
		const leading = this.#position === 'before';
		const at = leading ? index - this.#wrappers : index + this.#wrappers;
		const records = this.#records;
		if (records[at]?.type !== RT.rowDescent) return;
		if (
			this.#wrappers &&
			(records[at - 1]?.type !== RT.acBegin || records[at + 1]?.type !== RT.acEnd)
		)
			return;
		if (leading && records[at - this.#wrappers - 1]?.type !== RT.rowHdr) return;
		return leading ? 'first' : 'last';
	}

	newRow() {
		if (!this.#normal && this.#sample < 0) return;
		if (this.#normal?.length !== 2 || this.#normal[1] || !this.#position)
			throw new Error('The default text baseline for this binary worksheet is unavailable.');
		if (!this.#template) {
			const chunks: Uint8Array[] = [];
			let length = 0;
			for (let i = this.#sample - this.#wrappers; i <= this.#sample + this.#wrappers; i++) {
				const { type, data } = this.#records[i]!;
				if (data.length > 256 || (type === RT.rowDescent && data.length !== 2))
					throw new Error('The binary row baseline is malformed.');
				const record = binaryRecord(type, data.length);
				record.bytes.set(type === RT.rowDescent ? this.#normal : data, record.data.byteOffset);
				chunks.push(record.bytes);
				length += record.bytes.length;
			}
			this.#template = new Uint8Array(length);
			let at = 0;
			for (const chunk of chunks) {
				this.#template.set(chunk, at);
				at += chunk.length;
			}
		}
		return { position: this.#position, bytes: this.#template, count: 1 + 2 * this.#wrappers };
	}
}
