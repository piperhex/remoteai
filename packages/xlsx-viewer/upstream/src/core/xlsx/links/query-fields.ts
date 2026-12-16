import { NS, children, first, type XmlElement } from '../../xml/index';
import type { Table } from '../model';
import { boolAttr, numAttr } from '../read/xml-util';

/** Provider field index, generated record number, or a worksheet-owned column. */
export type QueryField = number | 'row' | 'keep' | 'fill' | 'calculated';

/** Use the table's original column ids to find fields after a move. An
 * ambiguous layout must not cause provider values to overwrite user columns. */
export function queryFields(
	root: XmlElement,
	width: number,
	table?: Table,
): QueryField[] | undefined {
	if (!Number.isSafeInteger(width) || width < 1 || width > 16384) return;
	const refresh = first(root, 'queryTableRefresh', NS.x);
	const list = refresh && first(refresh, 'queryTableFields', NS.x);
	const entries = list ? children(list, 'queryTableField', NS.x) : [];
	const numbered = boolAttr(root, 'rowNumbers') === true;
	let index = 0;
	const fallback = (i: number): QueryField => {
		if (table?.columns[i]?.calculatedColumnFormula) return 'calculated';
		if (i === 0 && numbered) return 'row';
		return index++;
	};
	if (!entries.length) {
		if (
			refresh &&
			(numAttr(refresh, 'unboundColumnsLeft') || numAttr(refresh, 'unboundColumnsRight'))
		)
			return;
		return Array.from({ length: width }, (_, i) => fallback(i));
	}
	const positions = new Map<number, number>();
	for (const [i, column] of table?.columns.entries() ?? []) {
		if (column.sourceId === undefined) continue;
		if (positions.has(column.sourceId)) return;
		positions.set(column.sourceId, i);
	}
	const ids = new Set<number>();
	const fields: QueryField[] = [];
	const hasColumnIds = entries.some((entry) => !!numAttr(entry, 'tableColumnId'));
	const left = refresh ? (numAttr(refresh, 'unboundColumnsLeft') ?? 0) : 0;
	const right = refresh ? (numAttr(refresh, 'unboundColumnsRight') ?? 0) : 0;
	if (![left, right].every((n) => Number.isInteger(n) && n >= 0 && n <= width)) return;
	const offset = entries.length + left + right === width ? left : 0;
	let rowNumbers = 0;
	for (const [i, entry] of entries.entries()) {
		const id = numAttr(entry, 'id');
		if (!id || ids.has(id) || boolAttr(entry, 'clipped')) return;
		ids.add(id);
		const col = numAttr(entry, 'tableColumnId');
		const pos = hasColumnIds ? (col ? positions.get(col) : undefined) : i + offset;
		if (pos === undefined || pos >= width || fields[pos] !== undefined) return;
		if (boolAttr(entry, 'rowNumbers')) {
			fields[pos] = 'row';
			rowNumbers++;
		} else if (table?.columns[pos]?.calculatedColumnFormula) fields[pos] = 'calculated';
		else if (boolAttr(entry, 'dataBound', true)) fields[pos] = index++;
		else fields[pos] = boolAttr(entry, 'fillFormulas') ? 'fill' : 'keep';
	}
	if (rowNumbers > 1 || (numbered && !rowNumbers)) return;
	for (let i = 0; i < width; i++) {
		if (fields[i] !== undefined) continue;
		if (table?.columns[i]?.calculatedColumnFormula) fields[i] = 'calculated';
		else if (i < left || i >= width - right) fields[i] = 'keep';
		else return;
	}
	return fields;
}
