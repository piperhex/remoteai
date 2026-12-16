import { MAX_COL, MAX_ROW, type CellRange } from '../address';
import { MAX_ODS_EMPTY_CELLS } from './odf';
import { addRunRange } from './read-validations';
import type { SheetContext } from './read-sheet';

interface ColumnRun {
	first: number;
	last: number;
	style: string;
}

/** Resolve table-cell style maps in precedence order (cell, row, column) before flattening
 * the styles to cell formats. One repeated XML rectangle can describe a whole worksheet. */
export class StyleRanges {
	readonly ranges = new Map<string, CellRange[]>();
	private readonly columns: ColumnRun[] = [];
	private remaining = MAX_ODS_EMPTY_CELLS;

	constructor(private readonly ctx: SheetContext) {}

	column(first: number, count: number, style: string | undefined): void {
		if (!style || !this.ctx.styles.conditionalMaps(style).length) return;
		const last = first + count - 1;
		const previous = this.columns[this.columns.length - 1];
		if (previous && previous.last + 1 === first && previous.style === style) previous.last = last;
		else this.columns.push({ first, last, style });
	}

	private add(style: string, row: number, endRow: number, col: number, endCol: number): void {
		if (!this.remaining) {
			this.ctx.warn('Some conditional style ranges exceeded the import limit.');
			return;
		}
		this.remaining--;
		addRunRange(this.ranges, style, {
			start: { row, col },
			end: { row: endRow, col: endCol },
		});
	}

	/** The row reader visits physical cell runs in order. Only unstyled runs need intersections. */
	row(row: number, repeat: number, fallback?: string) {
		const end = row + repeat - 1;
		let index = 0;
		return (col: number, count: number, explicit?: string) => {
			if (count <= 0 || row > MAX_ROW) return;
			const last = col + count - 1;
			const style = explicit ?? fallback;
			if (style) {
				if (this.ctx.styles.conditionalMaps(style).length) this.add(style, row, end, col, last);
				return;
			}
			if (!this.columns.length) return;
			// Jump past overridden columns without walking every column on each repeated row.
			let high = this.columns.length;
			while (index < high) {
				const mid = (index + high) >>> 1;
				if (this.columns[mid]!.last < col) index = mid + 1;
				else high = mid;
			}
			for (; index < this.columns.length; index++) {
				const run = this.columns[index]!;
				if (run.first > last) break;
				this.add(run.style, row, end, Math.max(col, run.first), Math.min(last, run.last));
				if (!this.remaining || run.last > last) break;
			}
		};
	}

	trailingRows(row: number): void {
		if (row <= MAX_ROW && this.columns.length) this.row(row, MAX_ROW - row + 1)(0, MAX_COL + 1);
	}
}
