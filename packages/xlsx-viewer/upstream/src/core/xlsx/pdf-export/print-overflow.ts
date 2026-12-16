// Text that overflows into empty cells prints where Excel prints it: past the last used column,
// which widens the printed range, and on the next page when it crosses a page edge.
import { staticPdfText, type PdfFontSet } from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import type { CellView } from '../layout/types';
import type { GridMetrics } from '../layout/metrics';
import { overflowExtent } from '../layout/sheet-queries';
import type { Worksheet } from '../model';

/** The cell padding `paintCellText` leaves before a single line. */
const TEXT_PADDING = 3;

/** C0 control characters, which print nothing. */
const CONTROL_CHARACTERS = new RegExp(
	`[${String.fromCharCode(0)}-${String.fromCharCode(31)}]`,
	'gu',
);

/**
 * The width (grid pixels) a single-line cell text covers from the edge it is aligned to: the
 * padding and indent before it, none after it, as Excel lets text reach the next cell as soon as
 * its glyphs pass the cell edge. Centred text takes the same padding, split between its sides:
 * Excel prints it into the next column once it leaves less than 2 px of the printed column.
 */
export function overflowTextWidth(view: CellView, fonts: PdfFontSet): number {
	const { family, sizePx: size, bold, italic } = view.font;
	const text = view.text.replace(CONTROL_CHARACTERS, '');
	const width = staticPdfText(text, { family, size, bold, italic }, fonts).width;
	return view.hAlign === 'center' || view.hAlign === 'centerContinuous'
		? width + TEXT_PADDING
		: width + TEXT_PADDING + view.indentPx;
}

/** The last column the text of the cell at (`row`, `col`) reaches, or undefined when it stays in. */
export function overflowEndColumn(
	sheet: Worksheet,
	metrics: GridMetrics,
	row: number,
	col: number,
	view: CellView,
	fonts: PdfFontSet,
): number | undefined {
	if (!view.text || !view.overflow || /[\r\n]/u.test(view.text)) return undefined;
	const width = overflowTextWidth(view, fonts);
	// Excel lays text out in whole pixels: a text within a pixel of the cell edge stays inside.
	if (width <= metrics.colWidth(col) + 1) return undefined;
	const extent = overflowExtent(sheet, metrics, row, col, width, view.hAlign);
	// Excel stops printed text at a cell that holds an empty string, as at any other value.
	const cells = sheet.rows.get(row);
	let endCol = col;
	while (endCol < extent.endCol && cells?.get(endCol + 1)?.value !== '') endCol++;
	return endCol > col ? endCol : undefined;
}

/** The nearest column left of `before` in `row` that holds a cell, if any. */
export function nearestCellLeftOf(sheet: Worksheet, row: number, before: number) {
	let nearest: number | undefined;
	for (const [col, cell] of sheet.rows.get(row) ?? []) {
		if (col >= before || (nearest !== undefined && col <= nearest)) continue;
		if ((cell.value !== null && cell.value !== '') || cell.formula !== undefined) nearest = col;
	}
	return nearest;
}

/** Where the text of the rows' last cells overflows, in grid pixels and columns. */
export interface PrintOverflow {
	/** The last used column widened to every column the text reaches. */
	endCol: number;
	/** The cells each overflowing text covers, from its own cell to the last column it reaches. */
	boxes: PixelBox[];
}

/**
 * The text of each row's last cell that overflows into the empty columns on its right, as Excel
 * prints a worksheet without a print area: a long note in the last used column adds the pages it
 * runs across, and a page it reaches prints even when it holds no cell.
 */
export function overflowPrintEnd(
	sheet: Worksheet,
	metrics: GridMetrics,
	endCol: number,
	viewAt: (row: number, col: number) => CellView,
	fonts: PdfFontSet,
): PrintOverflow {
	let last = endCol;
	const boxes: PixelBox[] = [];
	for (const [row, cells] of sheet.rows) {
		if (metrics.isRowHidden(row)) continue;
		let col: number | undefined;
		for (const [index, cell] of cells)
			if (
				((cell.value !== null && cell.value !== '') || cell.formula !== undefined) &&
				(col === undefined || index > col)
			)
				col = index;
		if (col === undefined || col > endCol || metrics.isColHidden(col)) continue;
		const reach = overflowEndColumn(sheet, metrics, row, col, viewAt(row, col), fonts);
		if (reach === undefined) continue;
		last = Math.max(last, reach);
		const x = metrics.colLeft(col);
		boxes.push({
			x,
			y: metrics.rowTop(row),
			w: metrics.colLeft(reach + 1) - x,
			h: metrics.rowHeight(row),
		});
	}
	return { endCol: last, boxes };
}
