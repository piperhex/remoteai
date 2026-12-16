import { formatRange, type CellRange } from '../address';
import { cellRange } from '../edit/range-math';
import type { SortCondition, SortState } from '../model';
import { NS, attr, intAttr, is, kids } from './odf';

/** ODF field numbers are relative to the database range. Excel stores the data rows only. */
export function dataRange(
	range: CellRange,
	across: boolean,
	header: boolean,
): CellRange | undefined {
	const row = range.start.row + (header && !across ? 1 : 0);
	const col = range.start.col + (header && across ? 1 : 0);
	if (row > range.end.row || col > range.end.col) return undefined;
	return cellRange(row, col, range.end.row, range.end.col);
}

function level(range: CellRange, across: boolean, offset: number): CellRange | undefined {
	const { start, end } = range;
	if (offset < 0 || !Number.isSafeInteger(offset)) return undefined;
	if (across) {
		const row = start.row + offset;
		return row <= end.row ? cellRange(row, start.col, row, end.col) : undefined;
	}
	const col = start.col + offset;
	return col <= end.col ? cellRange(start.row, col, end.row, col) : undefined;
}

export function readSort(
	node: Element,
	range: CellRange | undefined,
	across: boolean,
): SortState | undefined {
	if (
		!range ||
		attr(node, NS.table, 'target-range-address') ||
		attr(node, NS.table, 'algorithm') ||
		attr(node, NS.table, 'bind-styles-to-content') === 'false'
	)
		return undefined;
	const conditions: SortCondition[] = [];
	for (const key of kids(node)) {
		const order = attr(key, NS.table, 'order') ?? 'ascending';
		const type = attr(key, NS.table, 'data-type') ?? 'automatic';
		const ref = level(range, across, intAttr(key, NS.table, 'field-number', -1));
		if (
			!ref ||
			!is(key, NS.table, 'sort-by') ||
			type !== 'automatic' ||
			(order !== 'ascending' && order !== 'descending') ||
			conditions.length >= 64
		)
			return undefined;
		conditions.push({ ref, ...(order === 'descending' ? { descending: true } : {}) });
	}
	if (!conditions.length) return undefined;
	return {
		range,
		conditions,
		...(across ? { columnSort: true } : {}),
		...(attr(node, NS.table, 'case-sensitive') === 'true' ? { caseSensitive: true } : {}),
	};
}

/** Do not emit a partial sort. Reapplying a shorter list would change the order of tied rows. */
export function writeSort(state: SortState, loss: Set<string>, filter?: CellRange): string {
	const omit = () => {
		loss.add('Some saved sort settings cannot be represented in .ods.');
		return '';
	};
	const across = !!state.columnSort;
	const range = filter ? dataRange(filter, false, true) : state.range;
	if (
		!range ||
		(filter && across) ||
		formatRange(range) !== formatRange(state.range) ||
		!state.conditions.length ||
		state.conditions.length > 64
	)
		return omit();
	const axis = across ? 'row' : 'col';
	let keys = '';
	for (const condition of state.conditions) {
		const offset = condition.ref.start[axis] - range.start[axis];
		const ref = level(range, across, offset);
		if (
			!ref ||
			formatRange(ref) !== formatRange(condition.ref) ||
			condition.customList ||
			(condition.sortBy && condition.sortBy !== 'value')
		)
			return omit();
		const order = condition.descending ? 'descending' : 'ascending';
		keys += `<table:sort-by table:field-number="${offset}" table:order="${order}"/>`;
	}
	const sensitive = state.caseSensitive ? ' table:case-sensitive="true"' : '';
	return `<table:sort${sensitive}>${keys}</table:sort>`;
}
