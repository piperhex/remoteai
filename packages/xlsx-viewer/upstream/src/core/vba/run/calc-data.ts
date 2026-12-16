import type { CellRange } from '../../xlsx/address';
import type { CellValue } from '../../xlsx/model';
import { excelInput, requireBoundedCells } from './excel-values';
import { VbaHostError } from './host-objects';
import { officeNumeric, officeText } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireValue } from './wire';

export function calcNumber(value: CellValue): VbaWireValue {
	return {
		t: 'double',
		v: typeof value === 'number' || typeof value === 'boolean' ? Number(value) : 0,
	};
}

export function calcString(value: CellValue): string {
	if (value === null) return '';
	if (typeof value === 'object') return value.error;
	if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
	return String(value);
}

const sequence = (items: VbaWireValue[]): VbaWireValue => ({
	t: 'array',
	bounds: [[0, items.length - 1]],
	items,
});

// XCellRangeData is a sequence of rows. VBA's Range.Value instead uses
// a single two-dimensional array stored with the first index varying fastest.
export function calcData(sheet: VbaWorksheetPort, area: CellRange): VbaWireValue {
	requireBoundedCells(area);
	let chars = 0;
	const rows: VbaWireValue[] = [];
	for (let row = area.start.row; row <= area.end.row; row++) {
		const values: VbaWireValue[] = [];
		for (let col = area.start.col; col <= area.end.col; col++) {
			const value = sheet.read(row, col);
			if (typeof value === 'number' || typeof value === 'boolean') values.push(calcNumber(value));
			else {
				const text = calcString(value);
				chars += text.length;
				if (chars > 1_000_000) throw new VbaHostError(7);
				values.push(officeText(text));
			}
		}
		rows.push(sequence(values));
	}
	return sequence(rows);
}

function itemsOf(value: VbaWireValue, size: number) {
	if (value.t !== 'array' || value.bounds.length !== 1 || value.items.length !== size)
		throw new VbaHostError(1004);
	return value.items;
}

export function calcInput(value: VbaWireValue, area: CellRange): CellValue[][] {
	requireBoundedCells(area);
	let chars = 0;
	const rows = itemsOf(value, area.end.row - area.start.row + 1);
	return rows.map((row) =>
		itemsOf(row, area.end.col - area.start.col + 1).map((item) => {
			if (item.t !== 'string') return officeNumeric(item);
			chars += item.v.length;
			if (chars > 1_000_000) throw new VbaHostError(7);
			return item.v === '' ? null : excelInput(item);
		}),
	);
}
