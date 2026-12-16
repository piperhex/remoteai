// Refresh: writes the table a host data provider returned into the query table's range the way
// Excel refills a query table (header row, formatting of the first data row kept for new rows,
// formulas of adjacent columns filled down, leftover cells cleared). The provider's data is
// untrusted: it is bounded in rows, columns, cells and text length, and only ever becomes values.
import { columnLabel, formatRange, type CellRange } from '../address';
import { deleteCell, forEachCellInRange, getCell, putCell } from '../cells';
import { clearContents } from './cell-values';
import { translateFormula } from '../formula/transform';
import type { Cell, CellValue, Workbook } from '../model';
import { queryRangeName, queryTargets, type QueryTarget } from '../links/query-targets';
import { sweepingSlicers } from '../slicer/kept';
import {
	guardQueryFill,
	makeQuerySpace,
	movesTotals,
	needsQueryShift,
	type QueryResize,
} from './query-space';
import { renameColumnReferences, trimTableReferences } from './shift-table-references';
import { moveViewFilter } from './shift-named-views';
import { cellRange } from './range-math';
import {
	bounded,
	plan,
	RefreshError,
	REFRESH_MAX_CELLS,
	type Plan,
	type RefreshOutcome,
} from './query-plan';
export {
	RefreshError,
	REFRESH_MAX_CELLS,
	REFRESH_MAX_COLUMNS,
	REFRESH_MAX_ROWS,
	REFRESH_MAX_TEXT,
	headerNames,
	type RefreshOutcome,
} from './query-plan';
import type { EditScope } from './history';
import type { ConnectionRefreshResult } from '../../embedding/data-sources';
import type { EditContext } from './context';

/** Writes a checked plan; the caller runs it as an undo step. */
function write(ctx: EditContext, p: Plan, others: readonly QueryResize[]): RefreshOutcome {
	const { workbook } = ctx;
	const { target, next } = p;
	const sheet = workbook.sheets[target.sheet];
	if (!sheet) throw new RangeError(`No sheet at index ${target.sheet}`);
	const old = target.range;
	const headerStyle = new Map<number, number | undefined>();
	const dataStyle = new Map<number, number | undefined>();
	const firstData = old.start.row + (target.headers ? 1 : 0);
	for (let col = old.start.col; col <= old.end.col; col++) {
		headerStyle.set(col, getCell(sheet, old.start.row, col)?.styleId);
		dataStyle.set(col, getCell(sheet, Math.min(firstData, old.end.row), col)?.styleId);
	}
	const formulaColumns: { col: number; formula: string; style: number | undefined }[] = [];
	if (target.fillFormulas && next.end.row > old.end.row)
		for (let col = old.end.col + 1; ; col++) {
			const cell = getCell(sheet, Math.min(firstData, old.end.row), col);
			if (!cell?.formula) break;
			if (
				cell.arrayRange ||
				cell.dynamicArray ||
				(formulaColumns.length + 1) * (next.end.row - old.end.row) > REFRESH_MAX_CELLS
			)
				throw new RefreshError('blocked', 'This query table cannot be refreshed.');
			formulaColumns.push({ col, formula: cell.formula, style: cell.styleId });
		}
	const put = (row: number, col: number, value: CellValue, style: number | undefined) => {
		const existing = getCell(sheet, row, col);
		const cell: Cell = { value };
		if (existing?.cellMetadata !== undefined) cell.cellMetadata = existing.cellMetadata;
		const styleId = existing ? existing.styleId : target.preserveFormatting ? style : undefined;
		if (styleId) cell.styleId = styleId;
		putCell(sheet, row, col, cell);
	};
	let row = next.start.row;
	if (p.hasHeaderRow) {
		if (p.headers)
			p.headers.forEach((name, i) => {
				if (typeof p.fields[i] === 'number')
					put(row, next.start.col + i, name, headerStyle.get(next.start.col + i));
			});
		row++;
	}
	const table = target.table && sheet.tables.find((t) => t.id === target.table!.id);
	if (target.table && !table)
		throw new RefreshError('blocked', 'This query table cannot be refreshed.');
	const start = row;
	const oldLast = old.end.row - Number(!!target.table?.totalsRow);
	const formulas = p.fields.map((role, i) => {
		if (role === 'calculated') return table?.columns[i]?.calculatedColumnFormula;
		if (role === 'fill' && start <= oldLast)
			return getCell(sheet, start, next.start.col + i)?.formula;
		return undefined;
	});
	for (let n = 0; n < Math.max(table ? 1 : 0, p.rows.length); n++) {
		const values = p.rows[n];
		p.fields.forEach((field, i) => {
			const col = next.start.col + i;
			if (field === 'keep') return;
			if (field === 'calculated' || field === 'fill') {
				const existing = getCell(sheet, row, col);
				if (row <= oldLast && existing && (existing.formula || existing.value !== null)) return;
				const formula = formulas[i];
				if (!formula) return;
				put(row, col, null, dataStyle.get(col));
				getCell(sheet, row, col)!.formula = translateFormula(formula, row - start, 0);
			} else
				put(
					row,
					col,
					field === 'row' ? (values ? n + 1 : null) : (values?.[field] ?? null),
					dataStyle.get(col),
				);
		});
		row++;
	}
	// Cells of the old range the new data no longer covers are emptied (their formats stay).
	if (!needsQueryShift(p) && next.end.row < old.end.row) {
		const rest = cellRange(next.end.row + 1, old.start.col, old.end.row, old.end.col);
		forEachCellInRange(sheet, rest, (cell, r, c) => {
			if (cell.styleId || cell.cellMetadata !== undefined) clearContents(cell);
			else deleteCell(sheet, r, c);
		});
	}
	// Formulas beside the table follow the new last row.
	const totals = target.table?.totalsRow ? 1 : 0;
	if (formulaColumns.length && next.end.row > old.end.row)
		guardQueryFill(
			ctx,
			sheet,
			p,
			others,
			cellRange(
				old.end.row + 1 - totals,
				old.end.col + 1,
				next.end.row - totals,
				old.end.col + formulaColumns.length,
			),
		);
	for (const fill of formulaColumns)
		for (let r = old.end.row + 1 - totals; r <= next.end.row - totals; r++) {
			const existing = getCell(sheet, r, fill.col);
			if (
				existing &&
				(existing.formula !== undefined ||
					existing.value !== null ||
					existing.arrayRange ||
					existing.valueMetadata !== undefined ||
					existing.cellMetadata !== undefined ||
					existing.inCellPicture ||
					'spillAnchor' in existing)
			)
				throw new RefreshError(
					'blocked',
					'This query table cannot be refreshed.',
					`${columnLabel(fill.col)}${r + 1}`,
				);
			const cell: Cell = {
				value: null,
				formula: translateFormula(fill.formula, r - Math.min(firstData, old.end.row), 0),
			};
			const style = existing?.styleId ?? fill.style;
			if (style) cell.styleId = style;
			putCell(sheet, r, fill.col, cell);
		}
	resizeTarget(workbook, target, next, p.names);
	return {
		rows: p.rows.length,
		columns: next.end.col - next.start.col + 1,
		truncated: p.truncated,
		range: next,
	};
}

function commit(ctx: EditContext, plans: Plan[]): RefreshOutcome[] {
	let budget = REFRESH_MAX_CELLS;
	for (const p of plans) {
		budget -= p.fields.length * Math.max(1, p.rows.length);
		if (budget < 0) throw new RefreshError('blocked', 'This query table cannot be refreshed.');
	}
	const sheets = new Set(plans.map((p) => p.target.sheet));
	const scopes: EditScope[] = plans.some(
		(p) => needsQueryShift(p) || movesTotals(p) || (p.target.table && p.headers),
	)
		? [{ kind: 'refs' }]
		: [];
	const protectedRanges = queryTargets(ctx.workbook)
		.filter(
			(target) =>
				sheets.has(target.sheet) &&
				!plans.some((p) => p.target.sheet === target.sheet && p.target.part === target.part),
		)
		.map((target) => ({ target, next: target.range }));
	for (const sheet of sheets) scopes.push({ kind: 'sheet', sheet });
	scopes.push({ kind: 'meta' });
	return ctx.run(
		'Refresh data',
		'cells',
		scopes,
		() =>
			sweepingSlicers(ctx.workbook, () => {
				const order = [...plans].sort(
					(a, b) => b.target.range.start.row - a.target.range.start.row,
				);
				const completed: QueryResize[] = [...protectedRanges];
				const results = new Map<Plan, RefreshOutcome>();
				for (const [index, p] of order.entries()) {
					const pending = order
						.slice(index + 1)
						.map(({ target }) => ({ target, next: target.range }));
					const others = [...completed, ...pending];
					makeQuerySpace(ctx, p, others);
					results.set(p, write(ctx, p, others));
					completed.push(p);
				}
				return plans.map((p) => ({ ...results.get(p)!, range: p.next }));
			}),
		{ structural: true },
	);
}

/** Refills `target` with `result` as one undo step. */
export function applyQueryResult(
	ctx: EditContext,
	target: QueryTarget,
	result: ConnectionRefreshResult,
): RefreshOutcome {
	return commit(ctx, [plan(ctx.workbook, target, bounded(result))])[0]!;
}

/** Keeps the table or the hidden name that holds the query's range in step with the new data. */
function resizeTarget(
	workbook: Workbook,
	target: QueryTarget,
	next: CellRange,
	headers: string[] | undefined,
): void {
	const sheet = workbook.sheets[target.sheet];
	const table =
		target.table && sheet?.tables.find((t) => t === target.table || t.id === target.table?.id);
	if (table && sheet) {
		trimTableReferences(workbook, sheet, table, next);
		moveViewFilter(sheet, table.id, table.range, next);
		table.range = next;
		const names = headers ?? table.columns.map((c) => c.name);
		renameColumnReferences(workbook, sheet, table, names);
		const width = next.end.col - next.start.col + 1;
		table.columns = Array.from({ length: width }, (_, i) => {
			const existing = table.columns[i];
			const name = names[i] || existing?.name || `Column${i + 1}`;
			return existing ? { ...existing, name } : { name };
		});
		return;
	}
	const name = queryRangeName(workbook, target.sheet, target.name);
	if (name)
		name.formula =
			name.formula.slice(0, name.formula.lastIndexOf('!') + 1) +
			formatRange(next).replace(/([A-Z]+)(\d+)/g, '$$$1$$$2');
}

/**
 * Refills every query table that uses connection `id`; returns one outcome per query table. Every
 * table is checked first and all are written as one undo step, so a refusal changes nothing.
 */
export function applyConnectionData(
	ctx: EditContext,
	id: number,
	result: ConnectionRefreshResult,
): RefreshOutcome[] {
	const targets = queryTargets(ctx.workbook, id);
	if (!targets.length)
		throw new RefreshError(
			'empty',
			'No query table uses this connection, so there is nowhere to put the data.',
		);
	const data = bounded(result);
	return commit(
		ctx,
		targets.map((target) => plan(ctx.workbook, target, data)),
	);
}
