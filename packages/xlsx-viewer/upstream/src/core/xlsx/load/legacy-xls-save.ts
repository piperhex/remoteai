import { XlsDocument } from '@christophervr/ole2/xls-document';
import type { XlsCellValue } from '@christophervr/ole2/legacy-excel-workbook';
import { preserveLegacyStorages } from '../../vba/legacy-preservation';
import { binaryChanges } from '../binary-changes';
import { cellKey } from '../address';
import type { CellValue, Workbook } from '../model';

function refuse(): never {
	throw new Error('This change cannot be represented in an Excel 97-2003 copy.');
}

function scalar(value: CellValue): Exclude<XlsCellValue, null> {
	if (value === null) return refuse();
	if (typeof value !== 'object') return value;
	switch (value.error) {
		case '#NULL!':
		case '#DIV/0!':
		case '#VALUE!':
		case '#REF!':
		case '#NAME?':
		case '#NUM!':
		case '#N/A':
			return { error: value.error };
		default:
			return refuse();
	}
}

/** A separate copy of the exact file that was loaded. Never synthesize a BIFF
 * project from the converted workbook or guess document modules from tab order. */
export function writeLegacyCopy(
	bytes: Uint8Array,
	tabs: readonly number[],
	base: Workbook,
	book: Workbook,
	defaultXf: number,
): Uint8Array {
	const edits = binaryChanges(base, book, true);
	if (!edits.length) return bytes.slice();
	const doc = new XlsDocument(bytes);
	const blanks = new Map<number, Set<number>>();
	for (const { tab, row, col, value, added } of edits) {
		const index = tabs[tab];
		const target = index === undefined ? undefined : doc.sheets[index];
		if (!target) refuse();
		if (added) {
			// Unstyled BLANK and MULBLANK records are omitted from the grid.
			// Update them in place. Only ask ole2 to insert a truly absent cell.
			let existing = blanks.get(tab);
			if (!existing) {
				existing = new Set<number>();
				for (const cell of target.snapshot.cells)
					if (cell.value === null && cell.formula === undefined && !cell.formulaUndecoded)
						existing.add(cellKey(cell.row, cell.col));
				blanks.set(tab, existing);
			}
			if (!existing.has(cellKey(row, col))) {
				target.createCell(row, col, scalar(value), defaultXf);
				continue;
			}
		}
		target.cell(row, col).value = scalar(value);
	}
	const output = doc.serialize();
	preserveLegacyStorages(bytes, output, ['workbook', 'book']);
	return output;
}
