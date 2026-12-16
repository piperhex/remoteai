import { safeTableName } from '../table-name';
import { NS } from '../../xml/index';
import { formatRange } from '../address';
import { subtotalFormula } from '../table-totals';
import type { AutoFilter, Table, Worksheet } from '../model';
import { filterColumnXml as criteriaXml } from './filter-columns';
import { writeFormulaText } from '../read/formula-text';
import { filterColumnXml } from '../slicer/table-filter';
import { sortStateXml } from './sort-state';
import type { StyleWriter } from './styles';
import { tableColumnIds } from './table-column-ids';
import { XML_HEADER, attrs, escapeText, xstring } from './xml-out';

/** Excel's own text for a header cell value. */
const headerTextOf = (value: unknown): string | undefined =>
	typeof value === 'string'
		? value
		: typeof value === 'number' || typeof value === 'boolean'
			? String(value).toUpperCase()
			: undefined;

/**
 * Column names Excel will accept: they must equal the header cells' text and be unique (case
 * insensitive). Header cells whose value is not text are written as the column name.
 */
export function resolveTableColumns(
	sheet: Worksheet,
	table: Table,
): { names: string[]; headerText: Map<string, string> } {
	const headerText = new Map<string, string>();
	const used = new Set<string>();
	const width = table.range.end.col - table.range.start.col + 1;
	const names: string[] = [];
	for (let i = 0; i < width; i++) {
		const col = table.range.start.col + i;
		const row = table.range.start.row;
		const fromCell = table.headerRow
			? headerTextOf(sheet.rows.get(row)?.get(col)?.value)
			: undefined;
		let name =
			(fromCell?.trim() ? fromCell : undefined) ?? table.columns[i]?.name ?? `Column${i + 1}`;
		if (!name.trim()) name = `Column${i + 1}`;
		let unique = name;
		for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${name}${n}`;
		used.add(unique.toLowerCase());
		names.push(unique);
		const cell = sheet.rows.get(row)?.get(col);
		if (table.headerRow && (typeof cell?.value !== 'string' || cell.value !== unique))
			headerText.set(`${row}:${col}`, unique);
	}
	return { names, headerText };
}

export function tableXml(
	table: Table,
	id: number,
	names: readonly string[],
	styles?: StyleWriter,
	/** New parts take their custom totals from the worksheet, as patched parts do. */
	source?: { sheet: Worksheet; filter?: AutoFilter | null },
): string {
	const range = formatRange(table.range);
	const importedFilter = source?.filter;
	const filterEnd = { ...table.range.end, row: table.range.end.row - (table.totalsRow ? 1 : 0) };
	const criteria = importedFilter
		? (importedFilter.columns ?? []).map((column) => criteriaXml(column, styles)).join('')
		: table.columns
				.map((column, index) => (column.filter ? filterColumnXml(index, column.filter) : ''))
				.join('');
	const filterRef = formatRange({ start: table.range.start, end: filterEnd });
	const sort = sortStateXml(table.sortState, styles);
	const filterId = table.filterUid ? attrs({ 'xr:uid': table.filterUid }) : '';
	const filter =
		table.headerRow && importedFilter !== null
			? criteria || sort
				? `<autoFilter ref="${filterRef}"${filterId}>${criteria}${sort}</autoFilter>`
				: `<autoFilter ref="${filterRef}"${filterId}/>`
			: '';
	const ids = tableColumnIds(table, names.length);
	const columns = names
		.map((name, index) => {
			const column = table.columns[index];
			const calculated = column?.calculatedColumnFormula
				? `<calculatedColumnFormula>${escapeText(writeFormulaText(column.calculatedColumnFormula))}</calculatedColumnFormula>`
				: '';
			const visible = table.totalsRow
				? source?.sheet.rows.get(table.range.end.row)?.get(table.range.start.col + index)?.formula
				: undefined;
			const formula =
				column?.totalsRowFunction === 'custom' ? (visible ?? column.totalsRowFormula) : undefined;
			const total = formula
				? `<totalsRowFormula>${escapeText(writeFormulaText(formula))}</totalsRowFormula>`
				: '';
			const values = attrs({
				id: ids[index],
				'xr3:uid': column?.uid,
				name: xstring(name),
				totalsRowFunction: column?.totalsRowFunction,
				totalsRowLabel: xstring(column?.totalsRowLabel),
			});
			return calculated || total
				? `<tableColumn${values}>${calculated}${total}</tableColumn>`
				: `<tableColumn${values}/>`;
		})
		.join('');
	const style = attrs({
		name: table.styleName,
		showFirstColumn: table.showFirstColumn ?? false,
		showLastColumn: table.showLastColumn ?? false,
		showRowStripes: table.showRowStripes ?? true,
		showColumnStripes: table.showColumnStripes ?? false,
	});
	const head = attrs({
		id,
		name: table.name,
		displayName: table.displayName || table.name,
		ref: range,
		headerRowCount: table.headerRow ? undefined : 0,
		totalsRowCount: table.totalsRow ? 1 : undefined,
		totalsRowShown: table.totalsRow ? undefined : false,
	});
	const columnIds = table.columns.some((column) => column.uid);
	const revision =
		filterId || columnIds
			? ` xmlns:xr="${NS.xr}" xmlns:mc="${NS.mc}"` +
				(columnIds ? ` xmlns:xr3="${NS.xr3}" mc:Ignorable="xr xr3"` : ' mc:Ignorable="xr"')
			: '';
	return `${XML_HEADER}<table xmlns="${NS.x}"${revision}${head}>${filter}<tableColumns count="${names.length}">${columns}</tableColumns><tableStyleInfo${style}/></table>`;
}

/**
 * Totals-row formulas Excel requires to match the column's `totalsRowFunction`
 * (`SUBTOTAL(109,Table[Col])`); keyed `row:col`, only where the cell differs.
 */
export function totalsRowFormulas(
	sheet: Worksheet,
	table: Table,
	names: readonly string[],
): Map<string, string> {
	const out = new Map<string, string>();
	if (!table.totalsRow) return out;
	const row = table.range.end.row;
	names.forEach((name, index) => {
		const fn = table.columns[index]?.totalsRowFunction ?? '';
		const formula = subtotalFormula(fn, table.displayName || table.name, name);
		if (formula === undefined) return;
		const col = table.range.start.col + index;
		if (sheet.rows.get(row)?.get(col)?.formula !== formula) out.set(`${row}:${col}`, formula);
	});
	return out;
}

/**
 * The `name` and `displayName` to write. Names read from the source and left unedited are kept
 * exactly (Excel itself writes `name="T1" displayName="T1_"`); only names the user created or
 * changed are made safe, since `displayName` is what formulas refer to.
 */
export function resolveTableNames(
	table: Table,
	before: Pick<Table, 'name' | 'displayName'> | undefined,
	index: number,
): { name: string; displayName: string } {
	const display = table.displayName || table.name;
	const displayName =
		before && before.displayName === display ? display : safeTableName(display, index);
	const name =
		before && before.name === table.name
			? table.name
			: table.name === display
				? displayName
				: safeTableName(table.name, index);
	return { name, displayName };
}

export { safeTableName };
