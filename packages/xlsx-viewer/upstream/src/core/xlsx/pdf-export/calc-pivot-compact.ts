import { rangeContains, rangesIntersect, type CellRange } from '../address';
import { formatValue } from '../numfmt';
import type { GridMetrics } from '../layout/metrics';
import type { PixelBox } from '../layout/anchors';
import type { CellView } from '../layout/types';
import type { Workbook, Worksheet } from '../model';
import { pivotGrid, type PivotGrid } from '../pivot/aggregate';
import { pivotRowFields } from '../pivot/axes';
import { pivotCell, type PivotPrintLayout } from './calc-pivot-style';

interface CompactReport {
	stored: CellRange;
	outline: PivotPrintLayout;
	grid: PivotGrid;
}

interface PrintCell {
	view: CellView;
	box: PixelBox;
	spillRight?: number;
}

/** Calc expands compact row labels when the report also has a column field. */
export function calcCompactReports(sheet: Worksheet): CompactReport[] {
	return (sheet.pivotTables ?? []).flatMap((pivot) => {
		if (pivot.layout !== 'compact' || !pivot.columnField || pivot.valuesAxis === 'rows') return [];
		if (sheet.merges.some((merge) => rangesIntersect(merge, pivot.location))) return [];
		const rowFields = pivotRowFields(pivot).length;
		if (rowFields < 2) return [];
		const grid = pivotGrid({
			...pivot,
			layout: 'outline',
			captions: { ...pivot.captions, grandTotal: 'Total Result', subtotal: '{0} Result' },
		});
		const pageOffset = pivot.pageFilter ? 2 : 0;
		const firstDataRow = grid.firstDataRow - pageOffset;
		const { start, end } = pivot.location;
		const width = end.col - start.col + 1;
		if (
			grid.values.length !== end.row - start.row + 1 ||
			grid.rowLabelColumns !== rowFields ||
			grid.values[pageOffset]?.length !== width + rowFields - 1 ||
			firstDataRow < 2
		)
			return [];
		const grand = grid.columnEntries?.findIndex(({ kind }) => kind === 'grand') ?? -1;
		const stored = { start: { row: start.row + pageOffset, col: start.col }, end };
		return [
			{
				stored,
				grid,
				outline: {
					range: { ...stored, end: { ...end, col: end.col + rowFields - 1 } },
					firstDataRow,
					firstDataCol: rowFields,
					rows: (grid.rowEntries ?? []).map((item, index, rows) => ({
						kind:
							item.type === 'grand'
								? 'grand'
								: item.type && item.type !== 'blank'
									? 'subtotal'
									: 'detail',
						groupStart: item.indices[0] !== rows[index - 1]?.indices[0],
					})),
					grandCol: grand < 0 ? undefined : rowFields + grand,
					rowFields,
					grouped: true,
					singleField: undefined,
					grandCaption: 'Total Result',
					dataOnRows: false,
				},
			},
		];
	});
}

const projectedRow = ({ grid, outline, stored }: CompactReport, row: number) =>
	grid.values[grid.firstDataRow - outline.firstDataRow + row - stored.start.row];

/** The expanded pivot may replace a cached label with a caption in another script. */
export function calcCompactText(
	reports: readonly CompactReport[],
	row: number,
	col: number,
): string | undefined {
	const report = reports.find(({ stored }) => rangeContains(stored, { row, col }));
	if (!report) return undefined;
	const sourceCol = col - report.stored.start.col;
	if (sourceCol && row - report.stored.start.row >= report.outline.firstDataRow) return undefined;
	const labels = report.outline.firstDataCol;
	const first = sourceCol ? sourceCol + labels - 1 : 0;
	return projectedRow(report, row)
		?.slice(first, sourceCol ? first + 1 : labels)
		.filter((value): value is string => typeof value === 'string')
		.join(' ');
}

/** Split the visible pivot in place. On the last implicit slice it may use trailing white space. */
export function calcCompactCells(
	reports: readonly CompactReport[],
	workbook: Workbook,
	columns: readonly number[],
	columnWidth: GridMetrics['colWidth'],
	outerRight: number,
	x: readonly number[],
):
	| ((row: number, col: number, view: CellView, box: PixelBox) => PrintCell[] | undefined)
	| undefined {
	const onPage = reports.flatMap((report) => {
		const { start, end } = report.stored;
		const first = columns.indexOf(start.col);
		const last = columns.indexOf(end.col);
		const sourceCount = end.col - start.col + 1;
		if (first < 0 || last - first + 1 !== sourceCount) return [];
		const extra = report.outline.firstDataCol - 1;
		const widths = Array.from({ length: sourceCount + extra }, (_, i) =>
			columnWidth(start.col + i),
		);
		if (widths.some((width) => width <= 0)) return [];
		const natural = widths.reduce((sum, width) => sum + width, 0);
		const left = x[first]!;
		const right = last === columns.length - 1 ? outerRight : x[last + 1]!;
		const scale = Math.min(1, (right - left) / natural);
		const edges = [left];
		for (const width of widths) edges.push(edges.at(-1)! + width * scale);
		return [{ ...report, edges, right }];
	});
	if (!onPage.length) return undefined;
	return (row, col, source, box) => {
		const report = onPage.find(({ stored }) => rangeContains(stored, { row, col }));
		if (!report) return undefined;
		const { stored, outline, edges, right } = report;
		const sourceCol = col - stored.start.col;
		const r = row - stored.start.row;
		const labels = outline.firstDataCol;
		const destination = sourceCol ? sourceCol + labels - 1 : 0;
		const out: PrintCell[] = [];
		for (let i = 0; i < (sourceCol ? 1 : labels); i++) {
			const c = destination + i;
			const projected = r < outline.firstDataRow || c < labels;
			const value = projected ? (projectedRow(report, row)?.[c] ?? null) : null;
			const view = projected
				? {
						...source,
						text: formatValue(value, 'General', { date1904: workbook.date1904 }).text,
						isNumber: false,
						hAlign: 'left' as const,
					}
				: source;
			const painted = pivotCell(outline, row, stored.start.col + c, view);
			const rightEdge = edges[c + 1]!;
			const grandHeader = r === outline.firstDataRow - 1 && c === outline.grandCol;
			// A long measure caption can continue across the vacant cells above the field names.
			const topHeader = r < outline.firstDataRow - 1;
			const spillRight = grandHeader
				? Math.min(right, rightEdge + 12)
				: topHeader && c === 0
					? edges[labels]
					: undefined;
			if (topHeader && ((c > 0 && c < labels) || c === outline.grandCol))
				delete painted.borders.left;
			if (topHeader && c === labels && painted.text && painted.borders.left)
				painted.borders.right = painted.borders.left;
			out.push({
				view: {
					...painted,
					font: grandHeader ? { ...painted.font, bold: true } : painted.font,
					overflow: false,
				},
				box: { ...box, x: edges[c]!, w: edges[c + 1]! - edges[c]! },
				...(spillRight !== undefined ? { spillRight } : {}),
			});
		}
		return out;
	};
}
