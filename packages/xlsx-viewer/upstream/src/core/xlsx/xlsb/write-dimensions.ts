import { deepEqual } from '../../opc/model-equality';
import { MAX_COL, MAX_ROW } from '../address';
import type { ColumnInfo, RowInfo, Worksheet } from '../model';
import { DEFAULT_COL_WIDTH } from '../workbook';
import { RT } from './ids';
import type { XlsbRecord } from './records';
import type { CellRecordChanges } from './write-offsets';
import { binaryRecord, recordBytes, recordStart } from './write-record';
import { view } from './write-style-pool';

function refuse(): never {
	throw new Error('The binary worksheet cannot preserve these row or column settings.');
}

export interface DimensionEdits {
	rows: ReadonlyMap<number, RowInfo>;
	columns?: { before: Worksheet; after: Worksheet };
}

function remaining({ hidden: _hidden, height: _height, customHeight: _custom, ...other }: RowInfo) {
	return other;
}

export function dimensions(before: Worksheet, after: Worksheet): DimensionEdits | undefined {
	const rows = new Map<number, RowInfo>();
	for (const row of new Set([...before.rowInfo.keys(), ...after.rowInfo.keys()])) {
		const prior = before.rowInfo.get(row) ?? {};
		const next = after.rowInfo.get(row) ?? {};
		if (deepEqual(prior, next)) continue;
		if (
			!Number.isInteger(row) ||
			row < 0 ||
			row > MAX_ROW ||
			!deepEqual(remaining(prior), remaining(next)) ||
			(next.height !== undefined &&
				(!Number.isFinite(next.height) || next.height < 0 || next.height > 409.6))
		)
			refuse();
		rows.set(row, next);
	}
	if (!deepEqual(before.columns, after.columns)) return { rows, columns: { before, after } };
	return rows.size ? { rows } : undefined;
}

/** BrtRowHdr. Excel ignores miyRw on automatic rows and recomputes their heights. */
export function patchRowHeader(record: DataView, info: RowInfo): void {
	if (record.byteLength < 17) refuse();
	const custom = info.height !== undefined && info.customHeight;
	if (custom) record.setUint16(8, Math.round(info.height! * 20), true);
	const flags = record.getUint16(10, true) & ~0x3000;
	record.setUint16(10, flags | (custom ? 0x2000 : 0) | (info.hidden ? 0x1000 : 0), true);
}

function fixed({
	min: _min,
	max: _max,
	width: _width,
	hidden: _hidden,
	bestFit: _bestFit,
	customWidth: _custom,
	...rest
}: ColumnInfo) {
	return rest;
}

function boundaries(columns: readonly ColumnInfo[], points: Set<number>): void {
	let last = -1;
	for (const { min, max } of columns) {
		if (
			!Number.isInteger(min) ||
			!Number.isInteger(max) ||
			min <= last ||
			min > max ||
			max > MAX_COL
		)
			refuse();
		last = max;
		points.add(min);
		points.add(max + 1);
	}
}

/** Cut at both sets of boundaries. Even if the model coalesces two identical
 * formats, each original interval retains its own XF index and reserved bits. */
function columnRecords(
	before: Worksheet,
	after: Worksheet,
	original: readonly XlsbRecord[],
): Uint8Array[] {
	const points = new Set<number>();
	boundaries(before.columns, points);
	boundaries(after.columns, points);
	if (original.length !== before.columns.length) refuse();
	for (const [i, { type, data }] of original.entries()) {
		const prior = before.columns[i]!;
		if (
			type !== RT.colInfo ||
			data.length !== 18 ||
			view(data).getUint32(0, true) !== prior.min ||
			view(data).getUint32(4, true) !== prior.max
		)
			refuse();
	}
	const out: Uint8Array[] = [];
	let prior = 0;
	let next = 0;
	const cut = [...points].sort((a, b) => a - b);
	for (let i = 1; i < cut.length; i++) {
		const min = cut[i - 1]!;
		const max = cut[i]! - 1;
		while (before.columns[prior] && before.columns[prior]!.max < min) prior++;
		while (after.columns[next] && after.columns[next]!.max < min) next++;
		const old = (before.columns[prior]?.min ?? Infinity) <= min ? before.columns[prior] : undefined;
		const target = (after.columns[next]?.min ?? Infinity) <= min ? after.columns[next] : undefined;
		if (!old && !target) continue;
		if (!deepEqual(old ? fixed(old) : {}, target ? fixed(target) : {})) refuse();
		const { bytes, data } = binaryRecord(RT.colInfo, 18);
		if (old) bytes.set(original[prior]!.data, data.byteOffset);
		if (!target && !data.getUint32(12, true) && !(data.getUint16(16, true) & ~7)) continue;
		const width = target?.width ?? after.defaultColWidth ?? DEFAULT_COL_WIDTH;
		const digits = Math.round(width * 256);
		if (!Number.isFinite(digits) || digits < 0 || digits > 65535) refuse();
		data.setUint32(0, min, true);
		data.setUint32(4, max, true);
		data.setUint32(8, digits, true);
		const flags = data.getUint16(16, true) & ~7;
		data.setUint16(
			16,
			flags |
				(target?.hidden ? 1 : 0) |
				(target?.customWidth && target.width !== undefined ? 2 : 0) |
				(target?.bestFit ? 4 : 0),
			true,
		);
		out.push(bytes);
	}
	return out;
}

/** Replace only a complete standard column collection, before the cell table.
 * Return net record growth for the worksheet's shared record budget. */
export function patchColumns(
	input: readonly XlsbRecord[],
	bytes: Uint8Array,
	edits: CellRecordChanges,
	{ before, after }: NonNullable<DimensionEdits['columns']>,
): number {
	const sheet = input.findIndex(({ type }) => type === RT.beginSheetData);
	const begin = input.findIndex(({ type }) => type === RT.beginColInfos);
	const end = input.findIndex(({ type }) => type === RT.endColInfos);
	if (
		sheet < 0 ||
		begin < 0 !== end < 0 ||
		(begin >= 0 &&
			(end <= begin || end >= sheet || input[begin]!.data.length || input[end]!.data.length))
	)
		refuse();
	for (const [i, { type }] of input.entries()) {
		if (
			(type === RT.beginColInfos && i !== begin) ||
			(type === RT.endColInfos && i !== end) ||
			(type === RT.colInfo && (i <= begin || i >= end))
		)
			refuse();
	}
	const source = begin < 0 ? [] : input.slice(begin + 1, end);
	const chunks = columnRecords(before, after, source);
	if (chunks.length) {
		chunks.unshift(binaryRecord(RT.beginColInfos, 0).bytes);
		chunks.push(binaryRecord(RT.endColInfos, 0).bytes);
	}
	const start = recordStart(input, bytes, begin < 0 ? sheet : begin);
	edits.replace(start, begin < 0 ? start : recordStart(input, bytes, end + 1), recordBytes(chunks));
	return chunks.length - (begin < 0 ? 0 : end - begin + 1);
}
