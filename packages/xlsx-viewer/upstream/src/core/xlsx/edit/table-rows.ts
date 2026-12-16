// Row helpers for table edits: empty checks, clearing, and the totals row cells.
import { rangeContains, rangesIntersect, type CellRange } from '../address';
import { deleteCell, getCell, putCell } from '../cells';
import { moveReferencesInFormula } from '../formula/move';
import { isSpilledCell } from '../formula/spill';
import { intersectsPivot } from '../pivot/regions';
import type { Table, TableColumn, Workbook, Worksheet } from '../model';
import { cellRange } from './range-math';
import { rewriteFormulas } from './shift-formulas';
import { clearContents, writeValue } from './cell-values';
import { ensureCell, pruneCell } from './context';
import { subtotalFormula } from '../table-totals';

/** Blank-looking cells can belong to another table, a spill or a merge.
 * Keep the owning range intact when adding headers and totals. */
export function rowIsEmpty(
	sheet: Worksheet,
	row: number,
	lo: number,
	hi: number,
	owner?: Table,
): boolean {
	const range = cellRange(row, lo, row, hi);
	if (
		sheet.tables.some((t) => t !== owner && rangesIntersect(t.range, range)) ||
		sheet.dataTables?.some((data) => rangesIntersect(data.ref, range)) ||
		sheet.merges.some((merge) => rangesIntersect(merge, range)) ||
		sheet.hyperlinks.some((link) => rangesIntersect(link.range, range)) ||
		sheet.comments.some((comment) => rangeContains(range, comment.address)) ||
		intersectsPivot(sheet, range)
	)
		return false;
	const cells = sheet.rows.get(row);
	if (!cells) return true;
	for (const [col, cell] of cells)
		if (
			col >= lo &&
			col <= hi &&
			(cell.formula !== undefined ||
				cell.value !== null ||
				cell.richText ||
				cell.arrayRange ||
				cell.legacyFormula ||
				cell.dynamicArray ||
				isSpilledCell(cell) ||
				cell.valueMetadata !== undefined ||
				cell.cellMetadata !== undefined)
		)
			return false;
	return true;
}

/** Changing just a header must leave the column's formula, totals, filter,
 * and original XML identity attached. An explicit "none" clears a total. */
export function patchColumn(previous: TableColumn, patch: TableColumn): TableColumn {
	const column = { ...previous, ...structuredClone(patch), name: previous.name };
	if (previous.sourceId !== undefined) column.sourceId = previous.sourceId;
	else delete column.sourceId;
	if (previous.hasOpaqueFilterCriteria) column.hasOpaqueFilterCriteria = true;
	if (
		patch.totalsRowFunction !== undefined ||
		patch.totalsRowFormula !== undefined ||
		patch.totalsRowLabel !== undefined
	) {
		const fn = patch.totalsRowFunction ?? (patch.totalsRowFormula ? 'custom' : 'none');
		if (fn !== 'custom') delete column.totalsRowFormula;
		if (fn === 'none') delete column.totalsRowFunction;
		else column.totalsRowFunction = fn;
		if (patch.totalsRowLabel === undefined || fn !== 'none') delete column.totalsRowLabel;
	}
	return column;
}

/** Clears the contents of a row between two columns (formats stay). */
export function clearRow(sheet: Worksheet, row: number, lo: number, hi: number): void {
	for (let col = lo; col <= hi; col++) {
		const cell = getCell(sheet, row, col);
		if (!cell) continue;
		clearContents(cell);
		pruneCell(sheet, row, col);
	}
}

/** Move the totals that still belong to the table, keeping custom formulas and cell styles. */
export function relocateTotals(
	book: Workbook,
	sheet: Worksheet,
	old: CellRange,
	next: CellRange,
	refuse: () => never,
): void {
	if (old.end.row === next.end.row) return;
	const lo = Math.max(old.start.col, next.start.col);
	const hi = Math.min(old.end.col, next.end.col);
	if (hi < lo) return;
	const range = cellRange(old.end.row, lo, old.end.row, hi);
	const destination = cellRange(next.end.row, lo, next.end.row, hi);
	if (
		sheet.comments.some(
			({ address }) => rangeContains(range, address) || rangeContains(destination, address),
		) ||
		sheet.hyperlinks.some(
			(link) => rangesIntersect(range, link.range) || rangesIntersect(destination, link.range),
		)
	)
		refuse();
	for (let col = lo; col <= hi; col++) {
		for (const row of [old.end.row, next.end.row]) {
			const cell = getCell(sheet, row, col);
			if (cell && (cell.arrayRange || cell.dynamicArray || isSpilledCell(cell))) refuse();
		}
	}
	const move = {
		range,
		fromSheet: sheet.name,
		toSheet: sheet.name,
		dCol: 0,
		dRow: next.end.row - old.end.row,
		keepDestinationReferences: true,
	};
	rewriteFormulas(book, (formula, owner) => moveReferencesInFormula(formula, owner, move));
	for (let col = lo; col <= hi; col++) {
		const cell = getCell(sheet, old.end.row, col);
		if (cell) putCell(sheet, next.end.row, col, cell);
		else deleteCell(sheet, next.end.row, col);
		deleteCell(sheet, old.end.row, col);
	}
}

/**
 * Fills the totals row from the columns' `totalsRowLabel` / `totalsRowFunction`. When no column
 * has either yet, Excel's default applies: `Total` in the first column and a sum in the last.
 */
export function applyTotalsRow(
	sheet: Worksheet,
	table: Table,
	before?: readonly TableColumn[],
): void {
	const row = table.range.end.row;
	const { columns } = table;
	if (!before && !columns.some((c) => c.totalsRowFunction || c.totalsRowLabel)) {
		const first = columns[0];
		const last = columns[columns.length - 1];
		if (first && columns.length > 1) first.totalsRowLabel = 'Total';
		if (last) last.totalsRowFunction = 'sum';
	}
	columns.forEach((column, i) => {
		const col = table.range.start.col + i;
		const previous = before?.[i];
		if (
			previous &&
			previous.totalsRowLabel === column.totalsRowLabel &&
			previous.totalsRowFunction === column.totalsRowFunction &&
			previous.totalsRowFormula === column.totalsRowFormula
		)
			return;
		const name = column.totalsRowFunction ?? '';
		const formula = subtotalFormula(name, table.displayName || table.name, column.name);
		if (formula !== undefined) {
			const cell = ensureCell(sheet, row, col);
			clearContents(cell);
			cell.formula = formula;
		} else if (name === 'custom' && column.totalsRowFormula) {
			const cell = ensureCell(sheet, row, col);
			clearContents(cell);
			cell.formula = column.totalsRowFormula;
		} else if (column.totalsRowLabel && column.totalsRowFunction !== 'custom')
			writeValue(sheet, row, col, column.totalsRowLabel);
		else if (previous && name !== 'custom') clearRow(sheet, row, col, col);
	});
}
