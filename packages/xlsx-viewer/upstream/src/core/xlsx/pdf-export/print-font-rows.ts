// Rows without a saved height, as Excel sizes them when it opens a file: to the tallest font
// among their cells, formatted empty cells included, and never below the sheet's standard row.
import { MAX_COL } from '../address';
import { MergeSweep } from '../layout/merge-sweep';
import { lineHeightPoints } from '../layout/row-autofit';
import { cellFont, fontFamilyName } from '../layout/style-view';
import type { Font, Workbook, Worksheet } from '../model';
import { hasImplicitDefaultRowHeight } from '../read/worksheet';
import { styleAt } from '../styles';
import { printAutomaticRowPoints } from './print-line-height';

/**
 * Excel's standard row (points) for a sheet without an authored default height: one line of the
 * tallest font among the formats of its columns, a column without one taking the default font.
 * Excel recomputes it when it opens the file and ignores the saved `defaultRowHeight` (13.2 pt
 * for Arial 10, saved at 120 dpi, opens as 12.75 pt; every column formatted in Arial 8, 11.25 pt).
 */
export function standardRowPoints(workbook: Workbook, sheet: Worksheet, defaultFont: Font): number {
	const lineOf = (font: Font) =>
		lineHeightPoints(
			font.size && font.size > 0 ? font.size : (defaultFont.size ?? 11),
			fontFamilyName(font, workbook.theme),
			font,
		);
	let tallest = 0;
	let formatted = 0;
	for (const { min, max, styleId } of sheet.columns) {
		if (styleId === undefined) continue;
		tallest = Math.max(tallest, lineOf(cellFont(styleAt(workbook, styleId).font, defaultFont)));
		formatted += Math.min(max, MAX_COL) - Math.max(min, 0) + 1;
	}
	return formatted > MAX_COL ? tallest : Math.max(tallest, lineOf(defaultFont));
}

/**
 * The sheet's row information with a printed height for every row that has cells but no saved,
 * hidden or authored height, or undefined when no row needs one. A row takes the line height of
 * the tallest font among its cells, by size, family and face (cells inside a merge of more than one
 * cell are ignored, as Excel's AutoFit ignores them) when it is taller than the sheet's standard
 * row, converted for the printer when the default font is measured. In a sheet without
 * `sheetFormatPr` every row with cells is converted. A sheet whose default height is authored
 * (`customHeight`) keeps it.
 */
export function fontFittedRowInfo(
	workbook: Workbook,
	sheet: Worksheet,
	defaultFont: Font,
): Worksheet['rowInfo'] | undefined {
	if (sheet.format?.customHeight || !sheet.rows.size) return undefined;
	const family = fontFamilyName(defaultFont, workbook.theme);
	const defaultSize = defaultFont.size && defaultFont.size > 0 ? defaultFont.size : 11;
	const lineHeights = new Map<number, number>();
	const lineHeight = (styleId: number): number => {
		let height = lineHeights.get(styleId);
		if (height === undefined) {
			const font = cellFont(styleAt(workbook, styleId).font, defaultFont);
			const size = font.size && font.size > 0 ? font.size : defaultSize;
			height = lineHeightPoints(size, fontFamilyName(font, workbook.theme), font);
			lineHeights.set(styleId, height);
		}
		return height;
	};
	// Without sheetFormatPr every row with cells is converted for the printer.
	const implicit = hasImplicitDefaultRowHeight(sheet);
	const floor = standardRowPoints(workbook, sheet, defaultFont);
	const merges = new MergeSweep(sheet.merges);
	let rowInfo: Worksheet['rowInfo'] | undefined;
	for (const row of [...sheet.rows.keys()].sort((a, b) => a - b)) {
		const info = sheet.rowInfo.get(row);
		if (info?.height !== undefined || info?.hidden || info?.customHeight) continue;
		merges.moveTo(row);
		let tallest = floor;
		for (const [col, cell] of sheet.rows.get(row)!) {
			if (merges.at(col).spanned) continue;
			tallest = Math.max(tallest, lineHeight(cell.styleId ?? 0));
		}
		if (!implicit && tallest <= floor) continue;
		const height =
			printAutomaticRowPoints(
				tallest,
				family,
				defaultSize,
				!!defaultFont.bold,
				!!defaultFont.italic,
			) ?? tallest;
		(rowInfo ??= new Map(sheet.rowInfo)).set(row, { ...info, height });
	}
	return rowInfo;
}
