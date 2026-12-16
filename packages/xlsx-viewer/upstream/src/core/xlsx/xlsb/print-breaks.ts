import { NS } from '../../xml/index';
import { MAX_COL, MAX_ROW } from '../address';
import type { Worksheet } from '../model';
import { el } from '../write/xml-out';
import { RT } from './ids';
import type { Cursor } from './records';

/** Preserve partial and pivot breaks alongside the editable manual breaks. */
export class PrintBreaks {
	private group:
		| { rows: boolean; count: number; manual: number; seen: number; items: string[] }
		| undefined;

	constructor(
		private sheet: Worksheet,
		private unsupported: Set<string>,
	) {}

	read(type: number, cursor: Cursor): void {
		if (type === RT.beginRowBreaks || type === RT.beginColBreaks) {
			this.finish();
			if (cursor.remaining !== 8) return this.invalid();
			this.group = {
				rows: type === RT.beginRowBreaks,
				count: cursor.u32(),
				manual: cursor.u32(),
				seen: 0,
				items: [],
			};
			return;
		}
		const group = this.group;
		if (!group) return this.invalid();
		const { rows, count, items } = group;
		if (type === RT.pageBreak) {
			if (cursor.remaining !== 20 || items.length >= count || items.length >= 1026)
				return this.invalid();
			const id = cursor.u32();
			const min = cursor.u32();
			const max = cursor.u32();
			const man = cursor.u32();
			const pt = cursor.u32();
			if (
				id > (rows ? MAX_ROW : MAX_COL) ||
				min > max ||
				max > (rows ? MAX_COL : MAX_ROW) ||
				man > 1 ||
				pt > 1
			)
				return this.invalid();
			items.push(el('brk', { id, min, max, man, pt }));
			group.seen += man;
			return;
		}
		const name = rows ? 'rowBreaks' : 'colBreaks';
		if (
			cursor.remaining ||
			rows !== (type === RT.endRowBreaks) ||
			count !== items.length ||
			group.manual !== group.seen ||
			this.sheet.preserved.has(name)
		)
			return this.invalid();
		if (count)
			this.sheet.preserved.set(name, [
				el(
					name,
					{
						xmlns: NS.x,
						count,
						manualBreakCount: group.manual,
					},
					items.join(''),
				),
			]);
		this.group = undefined;
	}

	finish(): void {
		if (this.group) this.invalid();
	}

	private invalid(): void {
		this.unsupported.add('page breaks');
		this.group = undefined;
	}
}
