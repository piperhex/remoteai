import { MAX_COL, MAX_ROW } from '../address';
import { RT } from './ids';
import { readRecords } from './records';
import type { BinaryPackage } from './source';
import { binaryRecord, cellRecord } from './write-record';

function refuse(): never {
	throw new Error('The binary worksheet index cannot represent the new cells.');
}

/** [MS-XLSB] 2.4.696 and 2.4.699. A row mask selects up to 32 rows, a column
 * mask per populated row selects 1024-column segments, and each segment has
 * one offset relative to the first cell of the block. Empty rows have no mask. */
class IndexBlock {
	last: number;
	private rows = 0;
	private masks: number[] = [];
	private offsets: number[] = [];
	private previous = -1;

	constructor(readonly first: number) {
		this.last = first;
	}

	row(number: number): void {
		this.last = number;
		this.previous = -1;
	}

	cell(col: number, start: number): void {
		if (col <= this.previous || col > MAX_COL) refuse();
		if (this.previous < 0) {
			this.rows |= 1 << (this.last - this.first);
			this.masks.push(0);
		}
		if (col >> 10 !== this.previous >> 10) {
			const at = this.masks.length - 1;
			this.masks[at] = this.masks[at]! | (1 << (col >> 10));
			this.offsets.push(start);
		}
		this.previous = col;
	}

	write(append: (record: Uint8Array) => void): void {
		const range = this.last + 1 - this.first;
		const header = binaryRecord(RT.indexBlock, 16 + 4 * Math.floor((range + 32) / 32));
		header.data.setUint32(0, this.first, true);
		header.data.setUint32(4, this.last + 1, true);
		append(header.bytes);
		if (!this.rows) return;
		const size = 12 + 2 * this.masks.length + 4 * this.offsets.length;
		const { bytes, data } = binaryRecord(RT.indexRowBlock, size);
		const base = this.offsets[0]!;
		data.setUint32(0, this.rows, true);
		data.setBigUint64(4, BigInt(base), true);
		let pos = 12;
		for (const mask of this.masks) {
			data.setUint16(pos, mask, true);
			pos += 2;
		}
		for (const offset of this.offsets) {
			data.setUint32(pos, offset - base, true);
			pos += 4;
		}
		append(bytes);
	}
}

/** Only the standard SHEETINDEX grammar is replaceable. */
export function indexBlocks(
	original: Uint8Array,
	path: string,
	max: number,
	visit?: (block: Uint8Array) => void,
): number {
	let ends = 0;
	let seen = false;
	let paired = false;
	for (const { type, data } of readRecords(original, path, max)) {
		if (type === RT.indexPartEnd && seen && !data.length) ends++;
		else if (!ends && type === RT.indexBlock && data.length >= 16) {
			seen = true;
			paired = false;
		} else if (!ends && seen && !paired && type === RT.indexRowBlock && data.length >= 12) {
			paired = true;
			visit?.(data);
		} else refuse();
	}
	if (!ends || ends > 2) refuse();
	return ends;
}

/** Rebuild from the final record positions when even the first cell of a segment
 * can be new. Preserve the source's one or two BrtIndexPartEnd records. */
export function rebuildIndex(
	ends: number,
	sheet: Uint8Array,
	part: string,
	limits: BinaryPackage['limits'],
): Uint8Array {
	const chunks: Uint8Array[] = [];
	let length = 0;
	const append = (record: Uint8Array) => {
		length += record.length;
		if (length > limits.maxPartBytes || chunks.length >= limits.maxXmlElements) refuse();
		chunks.push(record);
	};
	let block: IndexBlock | undefined;
	let offset = 0;
	let active = false;
	for (const { type, data } of readRecords(sheet, part, limits.maxXmlElements)) {
		const start = offset;
		offset = data.byteOffset + data.length - sheet.byteOffset;
		if (type === RT.beginSheetData) {
			if (active || block) refuse();
			active = true;
		} else if (type === RT.endSheetData) {
			if (!active) refuse();
			active = false;
		} else if (active && type === RT.rowHdr) {
			const row = new DataView(data.buffer, data.byteOffset, data.length).getUint32(0, true);
			if (row > MAX_ROW || (block && row <= block.last)) refuse();
			if (!block || row - block.first >= 32) {
				block?.write(append);
				block = new IndexBlock(row);
			}
			block.row(row);
		} else if (active && cellRecord(type)) {
			if (!block || data.length < 8) refuse();
			block.cell(new DataView(data.buffer, data.byteOffset, data.length).getUint32(0, true), start);
		}
	}
	if (active || !block) refuse();
	block.write(append);
	for (let i = 0; i < ends; i++) append(binaryRecord(RT.indexPartEnd, 0).bytes);
	const result = new Uint8Array(length);
	offset = 0;
	for (const bytes of chunks) {
		result.set(bytes, offset);
		offset += bytes.length;
	}
	return result;
}
