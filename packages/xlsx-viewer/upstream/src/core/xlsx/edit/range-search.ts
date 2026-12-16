import { rangeContains, type CellAddress, type CellRange } from '../address';
import { compileWildcard } from '../formula/functions/wildcard';
import type { Workbook, Worksheet } from '../model';
import { displayText } from './context';
import { formulaBarText } from './input-text';

export interface RangeSearch {
	text: string;
	lookIn: 'formulas' | 'values' | 'comments' | 'threaded';
	wholeCell: boolean;
	matchCase: boolean;
	order: 'rows' | 'columns';
}

/** Find one cell in cyclic order. Skip unstored cells even in entire-column
 * ranges and keep only the best match. A subsequent call sees intervening edits. */
export function findRangeCell(
	book: Workbook,
	sheet: Worksheet,
	range: CellRange,
	query: RangeSearch,
	after: CellAddress,
	previous: boolean,
): CellAddress | undefined {
	if (!rangeContains(range, after)) throw new RangeError('Invalid search origin.');
	if (!query.text) return;
	const { start, end } = range;
	const height = end.row - start.row + 1;
	const width = end.col - start.col + 1;
	const size = height * width;
	const index = (row: number, col: number) =>
		query.order === 'columns'
			? (col - start.col) * height + row - start.row
			: (row - start.row) * width + col - start.col;
	const origin = index(after.row, after.col);
	const pattern = compileWildcard(query.text, query.matchCase);
	let best = size + 1;
	let match: CellAddress | undefined;
	// Bound the host work on behalf of one macro request, including scans
	// across sparse rows and long wildcard comparisons.
	let probes = 200_000;
	let comparisons = 20_000_000;
	const probe = () => {
		if (--probes < 0) throw new RangeError('The search exceeds the cell limit.');
	};
	function consider(row: number, col: number, text: string) {
		if (!text) return;
		const delta = (index(row, col) - origin) * (previous ? -1 : 1);
		const distance = delta > 0 ? delta : delta + size;
		if (distance >= best) return;
		comparisons -= text.length * query.text.length;
		if (comparisons < 0) throw new RangeError('The search exceeds the text limit.');
		if (query.wholeCell ? pattern.test(text) : pattern.search(text) !== -1) {
			best = distance;
			match = { row, col };
		}
	}
	if (query.lookIn === 'comments' || query.lookIn === 'threaded') {
		for (const comment of sheet.comments) {
			probe();
			if (!rangeContains(range, comment.address)) continue;
			const thread = !!(comment.threadedXml || comment.replies || comment.date || comment.mentions);
			if (thread !== (query.lookIn === 'threaded')) continue;
			const { row, col } = comment.address;
			consider(row, col, comment.text);
			for (const reply of comment.replies ?? []) {
				probe();
				consider(row, col, reply.text);
			}
		}
	} else {
		const visit = (row: number) => {
			probe();
			const cells = sheet.rows.get(row);
			if (!cells) return;
			const cellAt = (col: number) => {
				probe();
				const cell = cells.get(col);
				if (cell)
					consider(
						row,
						col,
						query.lookIn === 'values'
							? displayText(book, cell)
							: formulaBarText(book, cell, { quote: false }),
					);
			};
			if (cells.size < width) {
				for (const col of cells.keys()) {
					if (col >= start.col && col <= end.col) cellAt(col);
					else probe();
				}
			} else for (let col = start.col; col <= end.col; col++) cellAt(col);
		};
		if (sheet.rows.size < height) {
			for (const row of sheet.rows.keys()) {
				if (row >= start.row && row <= end.row) visit(row);
				else probe();
			}
		} else for (let row = start.row; row <= end.row; row++) visit(row);
	}
	return match;
}
