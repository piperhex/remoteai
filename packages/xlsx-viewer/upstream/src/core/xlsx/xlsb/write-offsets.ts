import type JSZip from 'jszip';
import { RT } from './ids';
import { indexBlocks, rebuildIndex } from './write-index';
import { cellRecord } from './write-record';
import type { BinaryPackage } from './source';

interface Replacement {
	start: number;
	end: number;
	bytes: Uint8Array;
	delta: number;
}

function refuse(): never {
	throw new Error('The worksheet binary index cannot be updated safely.');
}

/** Offsets refer to the original record headers, even after shared string remapping.
 * Translate offsets for replacements and rebuild segment masks for insertions. */
export class CellRecordChanges {
	private readonly edits: Replacement[] = [];
	private delta = 0;
	private sheetDataStart?: number;
	private readonly rowHeaders = new Set<number>();

	constructor(
		private readonly original: Uint8Array,
		private readonly limit: number,
	) {}

	markSheetDataStart(offset: number): void {
		if (this.sheetDataStart !== undefined) refuse();
		this.sheetDataStart = offset;
	}

	markRowHeader(offset: number): void {
		this.rowHeaders.add(offset);
	}

	replace(start: number, end: number, bytes: Uint8Array): void {
		if (start < (this.edits.at(-1)?.end ?? 0) || end < start || end > this.original.length)
			refuse();
		if (bytes.length === end - start && this.original[start] !== RT.cellIsst) {
			this.original.set(bytes, start);
			return;
		}
		this.delta += bytes.length - (end - start);
		if (this.original.length + this.delta > this.limit) refuse();
		this.edits.push({ start, end, bytes, delta: this.delta });
	}

	/** [MS-XLSB] 2.4.699. Translate each absolute cell position once, then
	 * express it relative to the translated base of the same 32-row block. */
	private translate(offset: number): number {
		if (!Number.isSafeInteger(offset) || offset < 0 || offset >= this.original.length) refuse();
		const type = this.original[offset]!;
		if (!cellRecord(type)) refuse();
		let lo = 0;
		let hi = this.edits.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			const change = this.edits[mid]!;
			if (change.start < offset || (change.start === offset && change.start === change.end))
				lo = mid + 1;
			else hi = mid;
		}
		const previous = this.edits[lo - 1];
		if (previous && previous.end > offset) refuse();
		return offset + (previous?.delta ?? 0);
	}

	private patchBlock(data: Uint8Array): void {
		if (data.length < 12) refuse();
		const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
		let position = 12;
		let offsets = 0;
		for (let rows = view.getUint32(0, true); rows; rows >>>= 1) {
			if (!(rows & 1)) continue;
			if (position + 2 > data.length) refuse();
			let mask = view.getUint16(position, true);
			if (!mask) refuse();
			while (mask) {
				offsets++;
				mask &= mask - 1;
			}
			position += 2;
		}
		if (position + offsets * 4 !== data.length) refuse();
		if (!offsets) return;
		const base = Number(view.getBigUint64(4, true));
		// Excel 16 anchors the first block at BrtBeginSheetData and can anchor
		// subsequent blocks at BrtRowHdr. Only normalize verified boundaries.
		const first =
			base === this.sheetDataStart || this.rowHeaders.has(base)
				? base + view.getUint32(position, true)
				: base;
		const translated = this.translate(first);
		view.setBigUint64(4, BigInt(translated), true);
		for (; position < data.length; position += 4) {
			const start = base + view.getUint32(position, true);
			const next = this.translate(start) - translated;
			if (next < 0 || next > 0xffffffff) refuse();
			view.setUint32(position, next, true);
		}
	}

	async apply(
		zip: JSZip,
		source: BinaryPackage,
		changed: Map<string, Uint8Array>,
		sheet: string,
	): Promise<void> {
		if (!this.edits.length) return;
		if (!source.indexes) refuse();
		const path = source.indexes.get(sheet);
		if (path === null) refuse();
		const result = new Uint8Array(this.original.length + this.delta);
		let cursor = 0;
		let out = 0;
		for (const edit of this.edits) {
			result.set(this.original.subarray(cursor, edit.start), out);
			out += edit.start - cursor;
			result.set(edit.bytes, out);
			out += edit.bytes.length;
			cursor = edit.end;
		}
		result.set(this.original.subarray(cursor), out);
		if (path) {
			if (changed.has(path) || path === source.main || path === source.strings) refuse();
			const bytes = await zip.file(path)?.async('uint8array');
			if (!bytes) refuse();
			const inserted = this.edits.some((edit) => edit.start === edit.end);
			const index = inserted ? bytes : Uint8Array.from(bytes);
			const ends = indexBlocks(
				index,
				path,
				source.limits.maxXmlElements,
				inserted ? undefined : (data) => this.patchBlock(data),
			);
			changed.set(path, inserted ? rebuildIndex(ends, result, sheet, source.limits) : index);
		}
		changed.set(sheet, result);
	}
}
