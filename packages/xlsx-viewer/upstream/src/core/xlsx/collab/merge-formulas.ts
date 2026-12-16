import type * as Y from 'yjs';
import { snapshotEqual } from '../../collab/merge-values';
import { forEachCell } from '../cells';
import { needsStoredResult } from '../formula/engine';
import type { Workbook } from '../model';
import { sharedWorkbook } from './schema';
import { sheetEntries } from './sheets';

/** Join by the shared key, since simultaneous sheet inserts can reassign a numeric sheet id. */
function sheetsOf(book: Workbook, doc: Y.Doc) {
	const sheets = new Map(book.sheets.map((sheet) => [sheet.sheetId, sheet]));
	return new Map(
		sheetEntries(sharedWorkbook(doc).sheets).map(
			(entry) => [entry.key, sheets.get(entry.sheetId)] as const,
		),
	);
}

/** Recover only results Excel can calculate but our engine cannot. Never attach an older
 * formula's result to a new formula, or guess between two independent cache refreshes. */
export function restoreStoredResults(
	workbook: Workbook,
	merged: Y.Doc,
	branches: readonly [Workbook, Y.Doc][],
	issues: string[],
): void {
	const stored = needsStoredResult(workbook);
	const sources = branches.map(([book, doc]) => sheetsOf(book, doc));
	const entries = sheetEntries(sharedWorkbook(merged).sheets);
	workbook.sheets.forEach((sheet, index) => {
		const key = entries[index]?.key;
		if (!key) return;
		const candidates = sources.map((source) => source.get(key));
		forEachCell(sheet, (cell, row, col) => {
			if (!cell.formula || !stored(cell.formula, index, row, col)) return;
			const [base, local, remote] = candidates.map((source) => {
				const prior = source?.rows.get(row)?.get(col);
				if (
					!prior ||
					prior.formula !== cell.formula ||
					!snapshotEqual(prior.arrayRange, cell.arrayRange)
				)
					return undefined;
				return prior.value ?? undefined;
			});
			if (
				local !== undefined &&
				remote !== undefined &&
				!snapshotEqual(local, remote) &&
				!snapshotEqual(base, local) &&
				!snapshotEqual(base, remote)
			) {
				if (!issues.length)
					issues.push('Conflicting saved results for a formula that cannot be recalculated.');
				return;
			}
			const value = snapshotEqual(local, base) ? (remote ?? local) : (local ?? remote);
			if (value !== undefined) cell.value = value;
		});
	});
}
