import type { BinaryChange } from '../binary-changes';
import type { CellValue } from '../model';
import { RT } from './ids';
import { rkNumber } from './sheet';
import type { SheetLinks } from './write-sheet-links';
import { binaryErrorCode, formulaRecord, ordinaryFormulaHeader } from './write-formula';
import { type SharedStringEdits, wideStringRecord } from './write-strings';

function refuse(): never {
	throw new Error('This cell cannot be changed safely in the binary workbook.');
}

/** Use an RK representation only if decoding gives the exact supplied value. */
function encodeRk(value: number): number | undefined {
	const view = new DataView(new ArrayBuffer(8));
	for (const scale of [0, 1]) {
		const n = scale ? value * 100 : value;
		if (Number.isInteger(n) && n >= -0x20000000 && n < 0x20000000) {
			const raw = (n << 2) | 2 | scale;
			if (rkNumber(raw) === value) return raw;
		}
		view.setFloat64(0, n, true);
		const raw = (view.getUint32(4, true) & ~3) | scale;
		if (rkNumber(raw) === value) return raw;
	}
	return undefined;
}

function scalarHeader(type: number, data: Uint8Array): Uint8Array {
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const expected =
		type === RT.cellBlank
			? 8
			: type === RT.cellBool || type === RT.cellError
				? 9
				: type === RT.cellRk || type === RT.cellIsst
					? 12
					: type === RT.cellReal
						? 16
						: type === RT.cellSt && data.length >= 12
							? 12 + 2 * view.getUint32(8, true)
							: refuse();
	if (data.length !== expected) refuse();
	return data.subarray(0, 8);
}

function scalarRecord(type: number, cell: Uint8Array, value: CellValue): Uint8Array {
	if (typeof value === 'string') return wideStringRecord(value, cell);
	const record = (kind: number, length: number) => {
		const bytes = new Uint8Array(10 + length);
		bytes.set([kind, 8 + length]);
		bytes.set(cell, 2);
		return bytes;
	};
	if (value === null) return record(RT.cellBlank, 0);
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) refuse();
		const rk = type === RT.cellRk ? encodeRk(value) : undefined;
		const bytes = rk === undefined ? record(RT.cellReal, 8) : record(RT.cellRk, 4);
		const payload = new DataView(bytes.buffer, 10);
		if (rk === undefined) payload.setFloat64(0, value, true);
		else payload.setUint32(0, rk, true);
		return bytes;
	}
	const code = typeof value === 'boolean' ? Number(value) : binaryErrorCode(value.error);
	if (!Number.isInteger(code) || code < 0 || code > 255) refuse();
	const bytes = record(typeof value === 'boolean' ? RT.cellBool : RT.cellError, 1);
	bytes[10] = code;
	return bytes;
}

export function newCellRecord(
	header: Uint8Array,
	edit: BinaryChange,
	sheets: SheetLinks,
): Uint8Array {
	return edit.formula === undefined
		? scalarRecord(RT.cellBlank, header, edit.value)
		: formulaRecord(header, edit.formula, edit.value, sheets);
}

/** An undecoded formula may look exactly like an ordinary value in the grid.
 * Only replace a formula record if the original model had a formula there. */
export function replaceCellRecord(
	part: string,
	type: number,
	data: Uint8Array,
	edit: BinaryChange,
	strings: SharedStringEdits,
	sheets: SheetLinks,
): Uint8Array | undefined {
	if (edit.replacesFormula)
		return newCellRecord(ordinaryFormulaHeader(type, data, part), edit, sheets);
	if (type === RT.cellRString) {
		if (edit.formula !== undefined) refuse();
		return strings.inline(part, data, edit);
	}
	if (edit.formatted && type !== RT.cellIsst) refuse();
	const header = scalarHeader(type, data);
	if (type === RT.cellIsst) {
		if (edit.formula === undefined && typeof edit.value === 'string') {
			strings.change(part, data, edit.value, edit.formatted);
			return undefined;
		}
		strings.change(part, data, null);
	}
	return edit.formula === undefined
		? scalarRecord(type, header, edit.value)
		: formulaRecord(header, edit.formula, edit.value, sheets);
}
