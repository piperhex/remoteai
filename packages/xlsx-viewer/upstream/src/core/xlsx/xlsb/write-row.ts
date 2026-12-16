import { MAX_COL, MAX_ROW } from '../address';
import type { BinaryChange } from '../binary-changes';
import type { RowInfo } from '../model';
import { patchRowHeader } from './write-dimensions';
import { RT } from './ids';
import type { CellRecordChanges } from './write-offsets';
import { binaryRecord, cellRecord } from './write-record';
import type { RowDescent } from './write-row-descent';

function refuse(): never {
	throw new Error('The new cells cannot be inserted safely in the binary worksheet.');
}

const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

interface Span {
	first: number;
	last: number;
}

/** [MS-XLSB] BrtRowHdr and BrtColSpan. Preserve the original formatting flags
 * and store a single range for each occupied 1024-column segment. */
function rowHeader(
	row: number,
	edits: readonly BinaryChange[],
	original?: Uint8Array,
	info?: RowInfo,
) {
	const spans = new Map<number, Span>();
	if (original) {
		const header = view(original);
		if (
			header.byteLength < 17 ||
			header.getUint32(0, true) !== row ||
			header.getUint16(10, true) & 0x4000
		)
			refuse();
		const count = header.getUint32(13, true);
		if (count > 16 || header.byteLength !== 17 + count * 8) refuse();
		let previous = -1;
		for (let i = 0; i < count; i++) {
			const first = header.getUint32(17 + 8 * i, true);
			const last = header.getUint32(21 + 8 * i, true);
			const segment = first >>> 10;
			if (first > last || last > MAX_COL || segment !== last >>> 10 || segment <= previous)
				refuse();
			spans.set(segment, { first, last });
			previous = segment;
		}
	}
	for (const { col } of edits) {
		const segment = col >>> 10;
		const span = spans.get(segment);
		if (!span) spans.set(segment, { first: col, last: col });
		else {
			span.first = Math.min(span.first, col);
			span.last = Math.max(span.last, col);
		}
	}
	const { bytes, data } = binaryRecord(RT.rowHdr, 17 + 8 * spans.size);
	if (original) bytes.set(original.subarray(0, 13), data.byteOffset);
	else data.setUint32(0, row, true); // Default row height, no XF or outline override.
	if (info) patchRowHeader(data, info);
	data.setUint32(13, spans.size, true);
	let at = 17;
	for (const span of [...spans.values()].sort((a, b) => a.first - b.first)) {
		data.setUint32(at, span.first, true);
		data.setUint32(at + 4, span.last, true);
		at += 8;
	}
	return bytes;
}

/** Merge additions in row-major order. A matching explicit blank goes through
 * the scalar writer. Never split an existing cell from metadata or a formula. */
export class RowInsertions {
	private dimensions: DataView | undefined;
	private readonly rows: [number, BinaryChange[]][] = [];
	private next = 0;
	private pending: BinaryChange[] = [];
	private at = 0;
	private previous = -1;
	private adjacent = false;

	constructor(
		private readonly changes: CellRecordChanges,
		private remaining: number,
		private readonly encode: (edit: BinaryChange) => Uint8Array,
		edits: ReadonlyMap<number, ReadonlyMap<number, BinaryChange>>,
		private empty: boolean,
		private readonly baseline?: RowDescent,
		private readonly properties?: ReadonlyMap<number, RowInfo>,
	) {
		const pending = new Set(properties?.keys());
		for (const [row, changes] of edits) {
			const added = [...changes.values()].filter((item) => item.added);
			if (!added.length) continue;
			pending.delete(row);
			if (
				!Number.isInteger(row) ||
				row < 0 ||
				row > MAX_ROW ||
				added.some(({ col }) => !Number.isInteger(col) || col < 0 || col > MAX_COL)
			)
				refuse();
			this.rows.push([row, added.sort((a, b) => a.col - b.col)]);
		}
		for (const row of pending) this.rows.push([row, []]);
		this.rows.sort(([a], [b]) => a - b);
	}

	get complete(): boolean {
		return this.next === this.rows.length && this.at === this.pending.length;
	}

	dimension(data: Uint8Array): void {
		if (data.length !== 16 || this.dimensions) refuse();
		this.dimensions = view(data);
	}

	private insert(edit: BinaryChange, start: number): void {
		const bounds = this.dimensions;
		if (!bounds || --this.remaining < 0) refuse();
		const { row, col } = edit;
		if (this.empty || row < bounds.getUint32(0, true)) bounds.setUint32(0, row, true);
		if (this.empty || row > bounds.getUint32(4, true)) bounds.setUint32(4, row, true);
		if (this.empty || col < bounds.getUint32(8, true)) bounds.setUint32(8, col, true);
		if (this.empty || col > bounds.getUint32(12, true)) bounds.setUint32(12, col, true);
		this.empty = false;
		this.changes.replace(start, start, this.encode(edit));
	}

	private boundary(row: number, data: Uint8Array, start: number, end: number): number {
		let count = 0;
		this.pending = [];
		this.at = 0;
		this.previous = -1;
		this.adjacent = true;
		while (this.next < this.rows.length) {
			const [index, edits] = this.rows[this.next]!;
			if (index > row) break;
			this.next++;
			if (index === row) {
				this.pending = edits;
				const properties = this.properties?.get(row);
				if (properties) patchRowHeader(view(data), properties);
				if (edits.length) this.changes.replace(start, end, rowHeader(row, edits, data));
				break;
			}
			if (--this.remaining < 0) refuse();
			this.changes.replace(
				start,
				start,
				rowHeader(index, edits, undefined, this.properties?.get(index)),
			);
			const descent = this.baseline?.newRow();
			if (descent && (this.remaining -= descent.count) < 0) refuse();
			if (descent?.position === 'before') this.changes.replace(start, start, descent.bytes);
			for (const edit of edits) this.insert(edit, start);
			if (descent?.position === 'after') this.changes.replace(start, start, descent.bytes);
			count += edits.length;
		}
		return count;
	}

	before(type: number, data: Uint8Array, start: number, end: number, index: number): number {
		if (this.at === this.pending.length && this.next === this.rows.length) return 0;
		const boundary = type === RT.rowHdr || type === RT.endSheetData;
		const edge = this.baseline?.boundary(index);
		if (!boundary && !cellRecord(type) && edge !== 'last') {
			this.adjacent = edge === 'first';
			return 0;
		}
		let count = 0;
		if (this.at < this.pending.length) {
			const flush = boundary || edge === 'last';
			const col = flush ? MAX_COL + 1 : view(data).getUint32(0, true);
			if (col <= this.previous || (!flush && col > MAX_COL)) refuse();
			for (; this.at < this.pending.length; this.at++) {
				const edit = this.pending[this.at]!;
				if (edit.col >= col) break;
				if (!this.adjacent || edit.col <= this.previous) refuse();
				this.insert(edit, start);
				count++;
			}
			if (this.pending[this.at]?.col === col && !boundary) this.at++;
			this.previous = col;
			this.adjacent = type >= RT.cellBlank && type <= RT.cellIsst;
		}
		if (boundary) {
			const row = type === RT.rowHdr ? view(data).getUint32(0, true) : MAX_ROW + 1;
			count += this.boundary(row, data, start, end);
		}
		return count;
	}
}
