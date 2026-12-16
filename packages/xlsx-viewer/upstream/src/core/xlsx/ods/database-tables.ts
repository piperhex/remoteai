import { rangeSize, rangesIntersect } from '../address';
import type { AutoFilter, TableColumn, Workbook, Worksheet } from '../model';
import { safeTableName } from '../table-name';
import { MAX_ODS_CELLS, NS, attr, is, kids } from './odf';

/** Named, local database ranges with ordinary headers can become Excel tables.
 * Do not manufacture headers over a formula, a blank or duplicate text. */
export function databaseTables(book: Workbook) {
	const names = new Set(book.definedNames.map((name) => name.name.toLowerCase()));
	let id = 0;
	let remaining = MAX_ODS_CELLS;
	return (db: Element, sheet: Worksheet, filter: AutoFilter, header: boolean) => {
		const name = attr(db, NS.table, 'name');
		if (
			!name ||
			/^(__Anonymous|Filter\d+$|Sort\d+$)/i.test(name) ||
			safeTableName(name, 0) !== name ||
			names.has(name.toLowerCase())
		)
			return false;
		const { range } = filter;
		const { start, end } = range;
		const cost = rangeSize(range);
		if (
			id >= 1024 ||
			cost <= 0 ||
			cost > remaining ||
			(header && start.row === end.row) ||
			kids(db).some((el) => !is(el, NS.table, 'sort') && !is(el, NS.table, 'filter')) ||
			filter.columns?.some((c) => !c.values && !c.blank) ||
			sheet.tables.some((table) => rangesIntersect(range, table.range)) ||
			(sheet.autoFilter && rangesIntersect(range, sheet.autoFilter.range)) ||
			sheet.merges.some((merge) => rangesIntersect(range, merge))
		)
			return false;
		remaining -= cost;
		const columns: TableColumn[] = [];
		const used = new Set<string>();
		for (let col = start.col; col <= end.col; col++) {
			const cell = header ? sheet.rows.get(start.row)?.get(col) : undefined;
			const title = header ? cell?.value : `Column${columns.length + 1}`;
			if (
				cell?.formula ||
				typeof title !== 'string' ||
				!title.trim() ||
				title.length > 255 ||
				used.has(title.toLowerCase())
			)
				return false;
			used.add(title.toLowerCase());
			columns.push({ name: title });
		}
		for (const { offset, values, blank } of filter.columns ?? [])
			columns[offset]!.filter = { values: values ?? [], ...(blank ? { blank } : {}) };
		sheet.tables.push({
			id: ++id,
			name,
			displayName: name,
			range,
			headerRow: header,
			totalsRow: false,
			columns,
			...(filter.sortState ? { sortState: filter.sortState } : {}),
		});
		names.add(name.toLowerCase());
		return true;
	};
}
