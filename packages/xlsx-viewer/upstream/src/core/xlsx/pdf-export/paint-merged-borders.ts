import type { PdfVectorPage } from '../../pdf/write';
import type { PrintMergeSpan } from '../layout/print-merges';
import type { BordersView } from '../layout/types';
import { paintCellEdge, type CellEdgePainter } from './paint-cell';

interface PrintAxis {
	indices: readonly number[];
	positions: readonly number[];
	start: number;
}

/** The outline of a merge can store different styles on each cell along its perimeter. */
export function paintMergedBorders(
	page: PdfVectorPage,
	merge: PrintMergeSpan,
	anchor: BordersView,
	rows: PrintAxis,
	columns: PrintAxis,
	gridLines: boolean,
	bordersAt: (row: number, col: number) => BordersView,
	paint: CellEdgePainter = paintCellEdge.bind(undefined, page),
): void {
	const { start, end } = merge.range;
	const left = columns.positions[columns.start]!;
	const right = columns.positions[columns.start + merge.colspan]!;
	const top = rows.positions[rows.start]!;
	const bottom = rows.positions[rows.start + merge.rowspan]!;
	for (let c = columns.start; c < columns.start + merge.colspan; c++) {
		const col = columns.indices[c]!;
		const from = columns.positions[c]!;
		const to = columns.positions[c + 1]!;
		paint(bordersAt(start.row, col).top ?? anchor.top, gridLines, from, top, to, top);
		paint(bordersAt(end.row, col).bottom ?? anchor.bottom, gridLines, from, bottom, to, bottom);
	}
	for (let r = rows.start; r < rows.start + merge.rowspan; r++) {
		const row = rows.indices[r]!;
		const from = rows.positions[r]!;
		const to = rows.positions[r + 1]!;
		paint(bordersAt(row, start.col).left ?? anchor.left, gridLines, left, from, left, to);
		paint(bordersAt(row, end.col).right ?? anchor.right, gridLines, right, from, right, to);
	}
}
