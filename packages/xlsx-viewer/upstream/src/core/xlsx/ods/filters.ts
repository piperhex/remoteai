// A sheet AutoFilter maps to an ODF database range with filter buttons. Columns
// combine with AND. Inside one column a checklist is OR, or a pair of comparisons.
import type { AutoFilter, AutoFilterColumn, Workbook } from '../model';
import { rangesIntersect } from '../address';
import { readTableFilteredRows, tableAutoFilter, tableFilterBounds } from '../slicer/table-filter';
import { databaseTables } from './database-tables';
import type { CustomFilterCondition } from '../model-filter';
import { NS, attr, child, esc, intAttr, is, kids } from './odf';
import { readTableRange, tableRange } from './ranges';
import { dataRange, readSort, writeSort } from './sort';
import { comparisonOperator, comparisons } from './validation-condition';

function readColumn(node: Element, width: number): AutoFilterColumn | undefined {
	const and = is(node, NS.table, 'filter-and');
	const conditions = and || is(node, NS.table, 'filter-or') ? kids(node) : [node];
	const first = conditions[0];
	if (!first) return undefined;
	const offset = intAttr(first, NS.table, 'field-number', -1);
	if (offset < 0 || offset >= width) return undefined;
	const values: string[] = [];
	const custom: CustomFilterCondition[] = [];
	let blank = false;
	let checklist = !and;
	for (const condition of conditions) {
		if (
			!is(condition, NS.table, 'filter-condition') ||
			intAttr(condition, NS.table, 'field-number', -1) !== offset ||
			attr(condition, NS.table, 'case-sensitive') === 'true'
		)
			return undefined;
		const op = attr(condition, NS.table, 'operator') ?? '';
		const value = attr(condition, NS.table, 'value') ?? '';
		const ranked = /^(top|bottom) (values|percent)$/.exec(op);
		if (ranked) {
			const n = Number(value);
			if (conditions.length !== 1 || !Number.isFinite(n) || n <= 0) return undefined;
			return {
				offset,
				top10: { top: ranked[1] === 'top', percent: ranked[2] === 'percent', value: n },
			};
		}
		if (op === 'empty' || op === '!empty') {
			if (op === 'empty') blank = true;
			else checklist = false;
			custom.push({ operator: op === 'empty' ? 'equal' : 'notEqual', value: ' ' });
			continue;
		}
		const operator = comparisonOperator(op);
		if (!operator) return undefined;
		if (operator === 'equal' && attr(condition, NS.table, 'data-type') !== 'number')
			values.push(value);
		else checklist = false;
		custom.push({ operator, value });
	}
	if (checklist)
		return { offset, ...(values.length ? { values } : {}), ...(blank ? { blank } : {}) };
	if (custom.length > 2) return undefined;
	return { offset, custom: { conditions: custom, ...(and ? { and: true } : {}) } };
}

export function readFilters(
	spreadsheet: Element,
	workbook: Workbook,
	warn: (message: string) => void,
) {
	const sheets = new Map(workbook.sheets.map((s) => [s.name, s]));
	const addTable = databaseTables(workbook);
	for (const db of kids(child(spreadsheet, NS.table, 'database-ranges'))) {
		if (!is(db, NS.table, 'database-range')) continue;
		const filter = child(db, NS.table, 'filter');
		const sort = child(db, NS.table, 'sort');
		const filtered = filter || attr(db, NS.table, 'display-filter-buttons') === 'true';
		if (kids(db).some((el) => el.localName.startsWith('database-source-')))
			warn('External database links are not imported. Only saved cells are available.');
		const target = readTableRange(attr(db, NS.table, 'target-range-address') ?? '');
		const sheet = target && sheets.get(target.sheet);
		const across = attr(db, NS.table, 'orientation') === 'column';
		const header = attr(db, NS.table, 'contains-header') !== 'false';
		const sorted =
			sort && target && readSort(sort, dataRange(target.range, across, header), across);
		if (sort && !sorted) warn('Some OpenDocument sort settings were not imported.');
		if (
			!filtered &&
			!across &&
			target &&
			sheet &&
			addTable(db, sheet, { range: target.range, ...(sorted ? { sortState: sorted } : {}) }, header)
		)
			continue;
		if (!filtered && !sort) {
			warn('Some named database ranges are available only as cells.');
			continue;
		}
		if (!filtered) {
			if (sheet && sorted && !sheet.sortState) sheet.sortState = sorted;
			else if (!sheet || sheet.sortState) warn('A saved sheet sort could not be imported.');
			continue;
		}
		if (!target || !sheet || across || !header || attr(filter, NS.table, 'target-range-address')) {
			warn('Some OpenDocument database ranges could not be imported as AutoFilters.');
			continue;
		}
		const { range } = target;
		const result: AutoFilter = { range };
		if (sorted) result.sortState = sorted;
		const root = kids(filter);
		const group =
			root.length === 1 && root[0] && is(root[0], NS.table, 'filter-and') ? root[0] : undefined;
		const entries = group ? kids(group) : root;
		const width = range.end.col - range.start.col + 1;
		const fields = new Set<number>();
		const columns: AutoFilterColumn[] = [];
		for (const entry of entries) {
			const col = readColumn(entry, width);
			if (!col || fields.has(col.offset)) {
				// A top-level AND can itself be a single two-condition field.
				const single = group && readColumn(group, width);
				if (single) columns.splice(0, columns.length, single);
				else {
					columns.length = 0;
					warn('Some filter criteria were not imported. The saved row visibility was kept.');
				}
				break;
			}
			fields.add(col.offset);
			columns.push(col);
		}
		if (columns.length) result.columns = columns;
		if (addTable(db, sheet, result, header)) continue;
		if (!sheet.autoFilter && !sheet.tables.some((table) => rangesIntersect(table.range, range)))
			sheet.autoFilter = result;
		else warn('Some OpenDocument database ranges could not be imported as AutoFilters.');
	}
	readTableFilteredRows(workbook);
}

const join = (conditions: string[], and: boolean): string => {
	const op = and ? 'and' : 'or';
	return conditions.length < 2
		? conditions.join('')
		: `<table:filter-${op}>${conditions.join('')}</table:filter-${op}>`;
};

function writeColumn(column: AutoFilterColumn, loss: Set<string>): string {
	const clause = (op: string, value: string, numeric = false) =>
		`<table:filter-condition table:field-number="${column.offset}" table:operator="${esc(op)}" table:data-type="${numeric ? 'number' : 'text'}" table:value="${esc(value)}"/>`;
	if (column.dynamic || column.color || column.icon || column.dateGroups?.length) {
		loss.add('Some AutoFilter criteria are not saved in .ods.');
		return '';
	}
	if (column.top10) {
		const { top, percent, value } = column.top10;
		return clause(
			`${top ? 'top' : 'bottom'} ${percent ? 'percent' : 'values'}`,
			String(value),
			true,
		);
	}
	if (column.custom) {
		const conditions: string[] = [];
		for (const { value, operator } of column.custom.conditions) {
			const equality = operator === 'equal' || operator === 'notEqual';
			if (equality && /[~*?]/.test(value)) {
				loss.add('Wildcard AutoFilter criteria are not saved in .ods.');
				return '';
			}
			conditions.push(
				equality && value === ' '
					? clause(operator === 'equal' ? 'empty' : '!empty', '')
					: clause(
							comparisons[operator],
							value,
							value.trim() !== '' && Number.isFinite(Number(value)),
						),
			);
		}
		return join(conditions, !!column.custom.and);
	}
	const values = column.values?.map((value) => clause('=', value)) ?? [];
	if (column.blank) values.push(clause('empty', ''));
	return join(values, false);
}

function databaseRange(
	sheet: string,
	name: string,
	filter: AutoFilter,
	header: boolean,
	loss: Set<string>,
) {
	const sort = filter.sortState
		? writeSort(filter.sortState, loss, header ? filter.range : undefined)
		: '';
	const columns =
		filter.columns
			?.filter((column) => {
				if (column.hiddenButton)
					loss.add('Individual AutoFilter buttons cannot be hidden in .ods.');
				return (
					column.values ||
					column.blank ||
					column.top10 ||
					column.custom ||
					column.dynamic ||
					column.dateGroups?.length ||
					column.color ||
					column.icon
				);
			})
			.map((column) => writeColumn(column, loss)) ?? [];
	const conditions = columns.every(Boolean) ? join(columns, true) : '';
	const body = sort + (conditions ? `<table:filter>${conditions}</table:filter>` : '');
	const target = esc(tableRange(sheet, filter.range));
	return `<table:database-range table:name="${esc(name)}" table:target-range-address="${target}" table:display-filter-buttons="${header}" table:contains-header="${header}">${body}</table:database-range>`;
}

export function writeFilters(workbook: Workbook, loss: Set<string>): string {
	let xml = '';
	const names = new Set(workbook.sheets.flatMap((s) => s.tables.map((t) => t.name.toLowerCase())));
	const next = (base: string, i: number) => {
		while (names.has((base + i).toLowerCase())) i++;
		names.add((base + i).toLowerCase());
		return base + i;
	};
	for (const [index, sheet] of workbook.sheets.entries()) {
		if (sheet.sortState) {
			const sort = writeSort(sheet.sortState, loss);
			const target = esc(tableRange(sheet.name, sheet.sortState.range));
			const orientation = sheet.sortState.columnSort ? 'column' : 'row';
			if (sort)
				xml += `<table:database-range table:name="${next('Sort', index + 1)}" table:target-range-address="${target}" table:orientation="${orientation}" table:contains-header="false">${sort}</table:database-range>`;
		}
		if (sheet.autoFilter)
			xml += databaseRange(sheet.name, next('Filter', index + 1), sheet.autoFilter, true, loss);
		for (const table of sheet.tables) {
			const filter: AutoFilter = tableAutoFilter(table) ?? { range: tableFilterBounds(table) };
			if (table.sortState) filter.sortState = table.sortState;
			if (table.filterNotModeled || table.columns.some((c) => c.hasOpaqueFilterCriteria))
				loss.add('Some Excel table filter criteria cannot be saved in .ods.');
			xml += databaseRange(sheet.name, table.name, filter, table.headerRow, loss);
		}
	}
	return xml ? `<table:database-ranges>${xml}</table:database-ranges>` : '';
}
