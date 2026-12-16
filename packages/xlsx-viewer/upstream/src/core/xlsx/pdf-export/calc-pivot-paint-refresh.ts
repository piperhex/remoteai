import type { PdfFontSet, PdfVectorPage } from '../../pdf/write';
import { rangeContains } from '../address';
import type { PrintPage } from '../layout/print-layout';
import type { GridMetrics } from '../layout/metrics';
import type { PixelBox } from '../layout/anchors';
import type { CellView } from '../layout/types';
import { formatValue } from '../numfmt';
import type { CalcPivotRefresh } from './calc-pivot-refresh';
import { pivotCell, type PivotPrintLayout } from './calc-pivot-style';
import { paintCellBorders, paintCellSurface, paintCellText } from './paint-cell';

/** Fit the refreshed report inside the already paginated area. */
export function refreshedPivotsOnPage(
	refreshes: readonly CalcPivotRefresh[],
	printed: PrintPage,
	x: readonly number[],
	y: readonly number[],
	metrics: GridMetrics,
	bottom: number,
	allowExtension: boolean,
) {
	const { rows, columns } = printed;
	const onPage = refreshes.flatMap(({ saved, grid }) => {
		const { start, end } = saved.range;
		const firstRow = rows.indexOf(start.row);
		const firstCol = columns.indexOf(start.col);
		if (
			firstRow < 0 ||
			firstCol < 0 ||
			rows.indexOf(end.row) - firstRow !== end.row - start.row ||
			columns.indexOf(end.col) - firstCol !== end.col - start.col
		)
			return [];
		const lastRow = start.row + grid.values.length - 1;
		const lastBottom = y[firstRow]! + metrics.rowTop(lastRow + 1) - metrics.rowTop(start.row);
		if (lastBottom > bottom || (lastRow > (rows.at(-1) ?? -1) && !allowExtension)) return [];
		const layout: PivotPrintLayout = {
			...saved,
			range: { start, end: { ...end, row: lastRow } },
			firstDataRow: grid.firstDataRow,
			rows: (grid.rowEntries ?? []).map((entry, i, all) => ({
				kind:
					entry.type === 'grand'
						? 'grand'
						: entry.type && entry.type !== 'blank'
							? 'subtotal'
							: 'detail',
				groupStart: entry.indices[0] !== all[i - 1]?.indices[0],
			})),
			grouped: true,
		};
		return [{ saved, grid, layout, firstRow, firstCol }];
	});
	if (!onPage.length) return undefined;
	return {
		covers: (row: number, col: number) =>
			onPage.some(
				({ saved, layout }) =>
					rangeContains(saved.range, { row, col }) || rangeContains(layout.range, { row, col }),
			),
		paint(
			page: PdfVectorPage,
			fonts: PdfFontSet,
			viewAt: (row: number, col: number) => CellView,
			warn: (message: string) => void,
			withGrid: boolean,
			deviceScale: number,
		) {
			for (const { saved, grid, layout, firstRow, firstCol } of onPage) {
				const { start } = layout.range;
				for (const [r, values] of grid.values.entries()) {
					const row = start.row + r;
					const original = Math.min(row, saved.range.end.row);
					const top = y[firstRow]! + metrics.rowTop(row) - metrics.rowTop(start.row);
					const cells: { view: CellView; box: PixelBox }[] = [];
					for (const [c, value] of values.entries()) {
						const col = start.col + c;
						const { generalValue: _, ...base } = viewAt(original, col);
						const view = pivotCell(layout, row, col, {
							...base,
							borders: {},
							font: { ...base.font, bold: false },
							text: formatValue(value, 'General').text,
							overflow: false,
							isNumber: typeof value === 'number',
							hAlign: c >= layout.firstDataCol && typeof value === 'number' ? 'right' : 'left',
						});
						const left = x[firstCol + c]!;
						const box = {
							x: left,
							y: top,
							w: x[firstCol + c + 1]! - left,
							h: metrics.rowHeight(row),
						};
						paintCellSurface(page, view, box, warn, true);
						paintCellBorders(page, view.borders, box, withGrid);
						cells.push({ view, box });
					}
					for (const { view, box } of cells)
						paintCellText(page, view, box, fonts, warn, undefined, true, box, deviceScale);
				}
			}
		},
	};
}
