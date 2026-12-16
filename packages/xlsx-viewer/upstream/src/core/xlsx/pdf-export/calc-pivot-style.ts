import type { CellRange } from '../address';
import type { CellView, EdgeView } from '../layout/types';
import type { PdfCellView } from './paint-cell';

export interface PivotRow {
	kind: 'grand' | 'subtotal' | 'detail';
	groupStart: boolean;
}

export interface PivotPrintLayout {
	range: CellRange;
	firstDataRow: number;
	firstDataCol: number;
	rows: PivotRow[];
	emptyRows?: ReadonlySet<number>;
	grandCol: number | undefined;
	rowFields: number;
	grouped: boolean;
	singleField: string | undefined;
	grandCaption: string;
	dataOnRows: boolean;
	singleMeasureHeader?: string;
	measureCaption?: string;
	inheritedFormats?: (string | undefined)[];
	emptyPageFilter?: boolean;
}

export const FRAME: EdgeView = { widthPx: 8 / 3, style: 'solid', color: '#000000' };
export const RULE: EdgeView = { ...FRAME, widthPx: 4 / 3 };
export const TOTAL = 'Total Result';

export function pivotCell(
	pivot: PivotPrintLayout,
	row: number,
	col: number,
	view: CellView,
): PdfCellView {
	const { range, firstDataRow, firstDataCol, rows } = pivot;
	const r = row - range.start.row;
	const c = col - range.start.col;
	const item = rows[r - firstDataRow];
	const grandRow = item?.kind === 'grand';
	const subtotal = item?.kind === 'subtotal';
	const grandCol = c === pivot.grandCol;
	const header = r === firstDataRow - 1;
	const rowLabel = c < firstDataCol;
	const alignLabel = item && rowLabel && (pivot.rowFields === 1 || pivot.grouped);
	const groupLabel = alignLabel && c === 0 && pivot.grouped && Boolean(view.text);
	const boundary =
		r === firstDataRow || grandRow || subtotal || (pivot.rowFields > 1 && item?.groupStart);
	const bold = grandRow || subtotal || (grandCol && Boolean(item));
	const text =
		(grandRow && !pivot.dataOnRows && rowLabel && c === 0 && view.text) ||
		(header && grandCol && view.text)
			? pivot.grandCaption
			: header && c === 0 && pivot.singleField && view.text
				? pivot.singleField
				: header && c === firstDataCol && pivot.measureCaption
					? pivot.measureCaption
					: subtotal && rowLabel
						? view.text.replace(/ Total$/, ' Result')
						: c === 0 && rowLabel && pivot.emptyRows?.has(r - firstDataRow)
							? '(empty)'
							: view.text;
	return {
		...view,
		text,
		...(header && c === 0 && pivot.singleField ? { clipHeaderText: true } : {}),
		font: bold ? { ...view.font, bold: true } : view.font,
		hAlign: alignLabel ? 'left' : view.hAlign,
		indentPx: alignLabel ? (groupLabel && !grandRow && !subtotal ? 13 : 0) : view.indentPx,
		borders: {
			...view.borders,
			...(r === 0 ? { top: FRAME } : boundary || header ? { top: RULE } : {}),
			...(row === range.end.row ? { bottom: FRAME } : {}),
			...(c === 0
				? { left: FRAME }
				: c === firstDataCol || grandCol || (rowLabel && !grandRow && !subtotal)
					? { left: RULE }
					: {}),
			...(col === range.end.col ? { right: FRAME } : {}),
		},
	};
}
