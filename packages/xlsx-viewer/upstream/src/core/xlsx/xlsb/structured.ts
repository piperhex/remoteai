import { escapeStructuredColumn } from '../formula/structured';
import type { Table } from '../model';
import type { Cursor } from './records';

const areas: Readonly<Partial<Record<number, readonly string[]>>> = {
	0: [],
	1: ['#All'],
	2: ['#Headers'],
	4: ['#Data'],
	6: ['#Headers', '#Data'],
	8: ['#Totals'],
	12: ['#Data', '#Totals'],
	16: ['#This Row'],
};

/** PtgList ([MS-XLSB] 2.5.98.52). Resolve only local tables. A nonresident
 * reference uses a different structure in the supplemental formula data. */
export function readTableReference(
	reader: Cursor,
	resolve: (ixti: number, id: number) => Table | undefined,
): string | undefined {
	if (reader.u8() !== 0x19) return undefined;
	const ixti = reader.u16();
	const flags = reader.u16();
	const columns = flags & 3;
	const rows = areas[(flags >>> 2) & 31];
	const id = reader.u32();
	const first = reader.u16();
	const last = reader.u16();
	if (flags & 0x3000 || columns === 3 || !rows) return undefined;
	const table = resolve(ixti, id);
	if (!table) return undefined;
	const items = rows.map((area) => `[${area}]`);
	if (columns) {
		const from = table.columns[first];
		const to = table.columns[last];
		if (!from) return undefined;
		let spec = `[${escapeStructuredColumn(from.name)}]`;
		if (columns === 2) {
			if (!to || first > last) return undefined;
			spec += `:[${escapeStructuredColumn(to.name)}]`;
		}
		items.push(spec);
	}
	const name = table.displayName;
	if (!items.length) return `${name}[#Data]`;
	if (items.length === 1 && columns !== 2 && !(flags & 0x80)) return name + items[0];
	const padding = flags & 0x80 ? ' ' : '';
	return `${name}[${padding}${items.join(flags & 0x100 ? ', ' : ',')}${padding}]`;
}
