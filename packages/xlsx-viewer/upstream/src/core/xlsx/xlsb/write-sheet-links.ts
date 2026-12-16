import type JSZip from 'jszip';
import { RT } from './ids';
import { readRecords, type XlsbRecord } from './records';
import type { BinaryPackage } from './source';
import { binaryRecord, recordBytes, recordStart } from './write-record';

function refuse(): never {
	throw new Error('The binary workbook sheet references cannot be extended safely.');
}

const supports = new Set<number>([RT.supSelf, RT.supSame, RT.supBookSrc, RT.supAddin]);
const externalRecords = new Set<number>([
	...supports,
	RT.placeholderName,
	RT.beginExternals,
	RT.endExternals,
	RT.externSheet,
]);

/** [MS-XLSB] 2.1.7 Workbook. EXTERNALS follows the optional function group.
 * Preserve every SUP index, including add-in and external links that cannot
 * be used as local sheet references. */
function linkTable(records: readonly XlsbRecord[], count: number) {
	const end = records.findIndex((r) => r.type === RT.endBundleShs);
	if (end < 0 || records.some((r, i) => i !== end && r.type === RT.endBundleShs)) refuse();
	let i = end + 1;
	if (records[i]?.type === RT.beginFnGroup) {
		i++;
		while (records[i]?.type === RT.fnGroup) i++;
		if (records[i++]?.type !== RT.endFnGroup) refuse();
	}
	const start = i;
	const create = records[i]?.type !== RT.beginExternals;
	let self: number | undefined;
	let links = 0;
	if (!create) {
		i++;
		while (supports.has(records[i]?.type ?? -1)) {
			const type = records[i++]!.type;
			if (type === RT.supSelf) {
				if (self !== undefined) refuse();
				self = links;
			}
			if (type === RT.supAddin || type === RT.supSame) {
				if (type === RT.supAddin && records[i]?.type !== RT.placeholderName) refuse();
				while (records[i]?.type === RT.placeholderName) i++;
			}
			links++;
		}
		const record = records[i];
		if (
			record?.type !== RT.externSheet ||
			records[i + 1]?.type !== RT.endExternals ||
			record.data.length !== 4 + count * 12
		)
			refuse();
	} else if (count) refuse();
	const after = create ? start : i + 2;
	if (records.some((r, j) => (j < start || j >= after) && externalRecords.has(r.type))) refuse();
	return { create, index: i, self, links };
}

/** One save's append-only BrtExternSheet slots. A failed save, undo or second
 * Save As must never see speculative allocations from another copy. */
export class SheetLinks {
	private readonly added = new Map<string, { slot: number; first: number; last: number }>();

	constructor(private readonly source: BinaryPackage) {}

	get(key: string): number | undefined {
		const { indexes, tabs, skipped, count } = this.source.formulaSheets;
		const prior = indexes.get(key) ?? this.added.get(key)?.slot;
		if (prior !== undefined) return prior;
		const [from, to = from, extra] = key.split(':');
		const first = tabs.get(from!);
		const last = tabs.get(to!);
		const slot = count + this.added.size;
		if (
			extra !== undefined ||
			first === undefined ||
			last === undefined ||
			first > last ||
			skipped[first] !== skipped[last + 1] ||
			slot >= 0xffff
		)
			return undefined;
		this.added.set(key, { slot, first, last });
		return slot;
	}

	async apply(zip: JSZip, changed: Map<string, Uint8Array>): Promise<void> {
		if (!this.added.size) return;
		const {
			main,
			limits,
			formulaSheets: { count },
		} = this.source;
		const bytes = changed.get(main) ?? (await zip.file(main)?.async('uint8array')) ?? refuse();
		const records = readRecords(bytes, main, limits.maxXmlElements);
		const { create, index, self, links } = linkTable(records, count);
		const chunks = [bytes.subarray(0, recordStart(records, bytes, index))];
		if (create) chunks.push(binaryRecord(RT.beginExternals, 0).bytes);
		if (self === undefined) chunks.push(binaryRecord(RT.supSelf, 0).bytes);
		// BrtExternSheet (2.4.672) has a count followed by 12-byte Xti entries.
		const length = count + this.added.size;
		const table = binaryRecord(RT.externSheet, 4 + length * 12);
		if (!create) new Uint8Array(table.data.buffer, table.data.byteOffset).set(records[index]!.data);
		table.data.setUint32(0, length, true);
		for (const { slot, first, last } of this.added.values()) {
			const offset = 4 + slot * 12;
			table.data.setUint32(offset, self ?? links, true);
			table.data.setInt32(offset + 4, first, true);
			table.data.setInt32(offset + 8, last, true);
		}
		chunks.push(table.bytes);
		if (create) chunks.push(binaryRecord(RT.endExternals, 0).bytes);
		chunks.push(bytes.subarray(recordStart(records, bytes, create ? index : index + 1)));
		if (records.length + (create ? 4 : Number(self === undefined)) > limits.maxXmlElements)
			refuse();
		changed.set(main, recordBytes(chunks));
	}
}
