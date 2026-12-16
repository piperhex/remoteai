// Which paginated pages a printer receives: Excel leaves out the blank pages that end a sheet
// without a print area, Calc leaves out every blank page.
import type { PixelBox } from '../layout/anchors';
import type { GridMetrics } from '../layout/metrics';
import { hasPrintContent, type PrintPage } from '../layout/print-layout';
import type { Workbook, Worksheet } from '../model';

/** Whether `page` holds a cell with content, a fill or a border, or meets a drawing's bounds. */
export function pagePrintsContent(
	workbook: Workbook,
	sheet: Worksheet,
	metrics: GridMetrics,
	page: PrintPage,
	bounds: readonly PixelBox[],
): boolean {
	const { start, end } = page.range;
	const left = metrics.colLeft(start.col);
	const top = metrics.rowTop(start.row);
	const right = metrics.colLeft(end.col + 1);
	const bottom = metrics.rowTop(end.row + 1);
	if (bounds.some((b) => b.x < right && b.y < bottom && b.x + b.w > left && b.y + b.h > top))
		return true;
	return page.rows.some((row) => {
		const cells = sheet.rows.get(row);
		return (
			cells !== undefined &&
			page.columns.some((col) => {
				const cell = cells.get(col);
				return cell !== undefined && hasPrintContent(workbook, cell);
			})
		);
	});
}

/**
 * Whether a merge with printable content reaches `page`: Excel keeps the pages the merge covers,
 * its anchor hidden or not, even those where its text does not print.
 */
function pagePrintsMerge(workbook: Workbook, sheet: Worksheet, page: PrintPage): boolean {
	return sheet.merges.some(({ start, end }) => {
		const anchor = sheet.rows.get(start.row)?.get(start.col);
		return (
			anchor !== undefined &&
			hasPrintContent(workbook, anchor) &&
			page.rows.some((row) => row >= start.row && row <= end.row) &&
			page.columns.some((col) => col >= start.col && col <= end.col)
		);
	});
}

/**
 * Excel's printed pages for a sheet without a print area: the pages in print order without the
 * blank ones that end the sheet. A blank page between two printed ones is kept, as Excel keeps
 * it; a sheet with nothing to print keeps its pages.
 */
export function excelPrintPages(
	workbook: Workbook,
	sheet: Worksheet,
	metrics: GridMetrics,
	pages: readonly PrintPage[],
	bounds: readonly PixelBox[],
): PrintPage[] {
	const prints = (page: PrintPage) =>
		pagePrintsContent(workbook, sheet, metrics, page, bounds) ||
		pagePrintsMerge(workbook, sheet, page);
	let end = pages.length;
	while (end > 0 && !prints(pages[end - 1]!)) end--;
	return end === 0 || end === pages.length ? [...pages] : pages.slice(0, end);
}
