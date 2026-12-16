import type { CellRange } from '../../xlsx/address';
import { check, toBool, toNumber } from '../../xlsx/formula/coerce';
import { findAscending, findDescending, findExact } from '../../xlsx/formula/functions/lookup-core';
import { ERR, fail } from '../../xlsx/formula/values';
import { functionArray, type FunctionInputs } from './excel-functions-args';
import { excelValue } from './excel-values';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

export type RangeFactory = (sheet: VbaWorksheetPort, area: CellRange) => VbaWireObject;

/** Share the formula engine's exact wildcard matching, duplicate handling
 * and approximate searches. No formula evaluation or workbook access. */
export function lookup(
	name: 'Match' | 'VLookup' | 'HLookup',
	args: readonly VbaWireValue[],
	input: FunctionInputs,
): VbaWireValue {
	const source = args[1]!;
	const table = input.grid(source);
	if (source.t !== 'object' && source.t !== 'array') {
		toNumber(table.cells[0]!);
		fail(ERR.NA);
	}
	const { rows, cols, cells } = table;
	const match = name === 'Match';
	if (match && rows !== 1 && cols !== 1) fail(ERR.NA);
	const vertical = match ? cols === 1 : name === 'VLookup';
	const vector = {
		length: vertical ? rows : cols,
		get: (i: number) => cells[vertical ? i : i * rows]!,
	};
	const index = match ? 1 : Math.trunc(toNumber(input.value(args[2])));
	if (index < 1) fail(ERR.VALUE);
	if (index > (vertical ? cols : rows)) fail(ERR.REF);
	const mode = match
		? Math.sign(toNumber(input.value(args[2], 1)))
		: Number(toBool(input.value(args[3], true)));
	return input.lift([args[0]!], ([key]) => {
		const value = check(key ?? 0);
		if (typeof value === 'string' && value.length > 255) fail(ERR.VALUE);
		const at =
			mode === 0
				? findExact(vector, value, true, 'chars')
				: mode > 0
					? findAscending(vector, value)
					: findDescending(vector, value);
		if (at < 0) fail(ERR.NA);
		if (match) return at + 1;
		return check(cells[vertical ? (index - 1) * rows + at : at * rows + index - 1]!);
	});
}

/** INDEX(reference, ...) returns a Range, preserving its worksheet,
 * default member, read-only checks and the selected area's address.
 * INDEX(array, ...) returns the actual element or an array slice. */
export function index(
	args: readonly VbaWireValue[],
	input: FunctionInputs,
	range: RangeFactory,
): VbaWireValue {
	const source = args[0]!;
	const area = Math.trunc(toNumber(input.value(args[3], 1)));
	let row = Math.trunc(toNumber(input.value(args[1])));
	let col = Math.trunc(toNumber(input.value(args[2])));
	const pick = (rows: number, cols: number) => {
		if (args.length === 2 && rows === 1 && cols > 1) {
			col = row;
			row = 1;
		}
		if (row < 0 || col < 0 || row > rows || col > cols) fail(ERR.REF);
	};
	if (source.t === 'object') {
		const { sheet, areas } = input.refs.reference(source);
		const part = areas[area - 1];
		if (!part) fail(ERR.REF);
		const { start, end } = part;
		const rows = end.row - start.row + 1;
		const cols = end.col - start.col + 1;
		if (args.length === 2 && rows > 1 && cols > 1) fail(ERR.REF);
		pick(rows, cols);
		const r = start.row + row - 1;
		const c = start.col + col - 1;
		return range(sheet, {
			start: { row: row ? r : start.row, col: col ? c : start.col },
			end: { row: row ? r : end.row, col: col ? c : end.col },
		});
	}
	if (area !== 1) fail(ERR.REF);
	const { rows, cols, cells } = input.grid(source);
	pick(rows, cols);
	const read = (r: number, c: number) => cells[(col ? col - 1 : c) * rows + (row ? row - 1 : r)]!;
	if ((row && col) || source.t !== 'array') return excelValue(check(read(0, 0)));
	return functionArray(row ? 1 : rows, col ? 1 : cols, read);
}
