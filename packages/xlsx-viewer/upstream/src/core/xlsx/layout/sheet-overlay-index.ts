// Per-sheet spatial index of cell overlays (comments, merges, hyperlinks, list validations,
// column styles, and sparkline group data) built once per render pass and discarded on edit.
import { cellKey, type CellRange } from '../address';
import type { DataValidation, Hyperlink, SparklineGroup, Worksheet } from '../model';
import type { SparklineData } from './sparkline-view';

const MAX_INDEXED_CELLS = 256;

const contains = (r: CellRange, row: number, col: number): boolean =>
	row >= r.start.row && row <= r.end.row && col >= r.start.col && col <= r.end.col;

export class SheetOverlayIndex {
	private readonly commentKeys: Set<number> | undefined;
	private readonly mergeCells: Set<number> | undefined;
	private readonly largeMerges: readonly CellRange[];
	private readonly linkCells: Map<number, Hyperlink> | undefined;
	private readonly largeLinks: readonly Hyperlink[];
	private readonly listValidations: readonly DataValidation[];
	private readonly styledColumns: readonly { min: number; max: number; styleId: number }[];
	readonly sparklineGroups = new Map<SparklineGroup, SparklineData[]>();

	constructor(sheet: Worksheet) {
		if (sheet.comments.length) {
			const keys = new Set<number>();
			for (const c of sheet.comments) keys.add(cellKey(c.address.row, c.address.col));
			this.commentKeys = keys;
		}

		const largeMerges: CellRange[] = [];
		let mergeCells: Set<number> | undefined;
		for (const m of sheet.merges) {
			const count = (m.end.row - m.start.row + 1) * (m.end.col - m.start.col + 1);
			if (count <= MAX_INDEXED_CELLS) {
				mergeCells ??= new Set();
				for (let r = m.start.row; r <= m.end.row; r++)
					for (let c = m.start.col; c <= m.end.col; c++) mergeCells.add(cellKey(r, c));
			} else {
				largeMerges.push(m);
			}
		}
		this.mergeCells = mergeCells;
		this.largeMerges = largeMerges;

		const largeLinks: Hyperlink[] = [];
		let linkCells: Map<number, Hyperlink> | undefined;
		for (const h of sheet.hyperlinks) {
			const { start, end } = h.range;
			const count = (end.row - start.row + 1) * (end.col - start.col + 1);
			if (count <= MAX_INDEXED_CELLS) {
				linkCells ??= new Map();
				for (let r = start.row; r <= end.row; r++)
					for (let c = start.col; c <= end.col; c++) {
						const key = cellKey(r, c);
						if (!linkCells.has(key)) linkCells.set(key, h);
					}
			} else {
				largeLinks.push(h);
			}
		}
		this.linkCells = linkCells;
		this.largeLinks = largeLinks;

		this.listValidations = sheet.dataValidations.filter(
			(dv) => dv.type === 'list' && dv.showDropDown !== false,
		);
		this.styledColumns = sheet.columns
			.filter((c) => c.styleId !== undefined && c.styleId !== 0)
			.map((c) => ({ min: c.min, max: c.max, styleId: c.styleId! }));
	}

	hasComment(row: number, col: number): boolean {
		return this.commentKeys !== undefined && this.commentKeys.has(cellKey(row, col));
	}

	isMerged(row: number, col: number): boolean {
		if (this.mergeCells?.has(cellKey(row, col))) return true;
		for (let i = 0; i < this.largeMerges.length; i++)
			if (contains(this.largeMerges[i]!, row, col)) return true;
		return false;
	}

	hyperlinkAt(row: number, col: number): Hyperlink | undefined {
		const direct = this.linkCells?.get(cellKey(row, col));
		if (direct) return direct;
		for (let i = 0; i < this.largeLinks.length; i++) {
			const link = this.largeLinks[i]!;
			if (contains(link.range, row, col)) return link;
		}
		return undefined;
	}

	hasListValidation(row: number, col: number): boolean {
		for (let i = 0; i < this.listValidations.length; i++) {
			const ranges = this.listValidations[i]!.ranges;
			for (let j = 0; j < ranges.length; j++) if (contains(ranges[j]!, row, col)) return true;
		}
		return false;
	}

	columnStyleId(col: number): number {
		for (let i = 0; i < this.styledColumns.length; i++) {
			const info = this.styledColumns[i]!;
			if (col >= info.min && col <= info.max) return info.styleId;
		}
		return 0;
	}
}
