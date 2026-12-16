// BIFF12 parsed formulas (`Rgce` and its trailing `RgbExtra`, [MS-XLSB] 2.2.2 and 2.5.97) to A1
// formula text. Covers constants, references (2D, 3D, relative and their `#REF!` forms), names,
// operators, `PtgAttr` and functions (`PtgFunc`, `PtgFuncVar`, `_xlfn.` and add-in calls). Any
// other token (external tables, data tables, macro-only functions) makes the decode return
// `undefined`: the caller keeps the cached value and reports it, never a guessed formula.
import {
	BIFF_ERRORS,
	BINARY,
	formatNumber,
	stringLiteral,
} from '@christophervr/ole2/legacy-excel-workbook-ptg-text';
import { columnLabel as columnName } from '../address';
import type { Table } from '../model';
import { readTableReference } from './structured';
import { functionInfo, USER_FUNCTION } from './functions';
import { Cursor, MAX_COL, MAX_ROW } from './records';

export interface FormulaContext {
	table?(ixti: number, id: number): Table | undefined;
	/** The sheet prefix (without `!`) of an `XTI` index; `undefined` when it cannot be named. */
	sheetPrefix(ixti: number): string | undefined;
	/** The defined name (or `_xlfn.` function name) at a one-based `BrtName` index. */
	name(index: number): string | undefined;
	/** PtgNameX indexes the name table belonging to the supporting link. */
	nameX(ixti: number, index: number): string | undefined;
}

/** The cell a formula belongs to, the base of relative (`PtgRefN`, `PtgAreaN`) references. */
export interface FormulaBase {
	row: number;
	col: number;
}

/** The longest formula text (Excel's limit is 8,192 characters) and the work one decode may do. */
const MAX_CHARS = 16384;
const MAX_WORK = 1 << 20;

class Unsupported extends Error {}

interface Loc {
	row: number;
	col: number;
	rowRel: boolean;
	colRel: boolean;
}

/** A row and a column field (14-bit column, then row-relative and column-relative flags). */
function loc(row: number, field: number, base: FormulaBase | undefined): Loc {
	const rowRel = (field & 0x8000) !== 0;
	const colRel = (field & 0x4000) !== 0;
	let col = field & 0x3fff;
	let r = row;
	if (base) {
		if (rowRel) r = (((base.row + (row | 0)) % (MAX_ROW + 1)) + MAX_ROW + 1) % (MAX_ROW + 1);
		if (colRel) {
			const offset = col & 0x2000 ? col - 0x4000 : col;
			col = (((base.col + offset) % (MAX_COL + 1)) + MAX_COL + 1) % (MAX_COL + 1);
		}
	}
	if (r > MAX_ROW || col > MAX_COL) throw new Unsupported();
	return { row: r, col, rowRel, colRel };
}

const cellText = (at: Loc) =>
	`${at.colRel ? '' : '$'}${columnName(at.col)}${at.rowRel ? '' : '$'}${at.row + 1}`;

function areaText(first: Loc, last: Loc): string {
	if (first.row === 0 && last.row === MAX_ROW)
		return `${first.colRel ? '' : '$'}${columnName(first.col)}:${last.colRel ? '' : '$'}${columnName(last.col)}`;
	if (first.col === 0 && last.col === MAX_COL)
		return `${first.rowRel ? '' : '$'}${first.row + 1}:${last.rowRel ? '' : '$'}${last.row + 1}`;
	return `${cellText(first)}:${cellText(last)}`;
}

/** The reference-class, same-sheet single cell or one-dimensional area used by a list rule. */
export function readListReference(reader: Cursor, token: number): string | undefined {
	if (token === 0x24 && reader.remaining === 6) {
		const row = reader.u32();
		const col = reader.u16();
		return row <= MAX_ROW ? cellText(loc(row, col, undefined)) : undefined;
	}
	if (token !== 0x25 || reader.remaining !== 12) return undefined;
	const r1 = reader.u32();
	const r2 = reader.u32();
	const c1 = reader.u16();
	const c2 = reader.u16();
	if (r1 > r2 || r2 > MAX_ROW) return undefined;
	const first = loc(r1, c1, undefined);
	const last = loc(r2, c2, undefined);
	if (first.col > last.col || (r1 !== r2 && first.col !== last.col)) return undefined;
	return areaText(first, last);
}

/** `PtgExtraArray`: rows, columns, then each value (`SerAr`). */
function arrayConstant(extra: Cursor): string {
	const rows = extra.u32();
	const cols = extra.u32();
	// Every value takes at least two bytes, so a forged size cannot expand past the data.
	if (rows * cols * 2 > extra.remaining) throw new Unsupported();
	const lines: string[] = [];
	for (let r = 0; r < rows; r++) {
		const values: string[] = [];
		for (let c = 0; c < cols; c++) {
			const type = extra.u8();
			if (type === 0x00) values.push(formatNumber(extra.f64()));
			else if (type === 0x01) values.push(stringLiteral(extra.chars(extra.u16())));
			else if (type === 0x02) values.push(extra.u8() ? 'TRUE' : 'FALSE');
			else if (type === 0x04) {
				values.push(BIFF_ERRORS[extra.u8()] ?? '#N/A');
				extra.skip(3);
			} else throw new Unsupported();
		}
		lines.push(values.join(','));
	}
	return `{${lines.join(';')}}`;
}

/**
 * Decodes `rgce` (with its `extra` data) to formula text without the leading `=`, or `undefined`
 * when a token cannot be represented. `base` is the formula's cell for shared formulas (relative
 * references are offsets from it); omit it for cell, array and name formulas.
 */
export function decodeFormula(
	rgce: Uint8Array,
	extra: Uint8Array,
	context: FormulaContext,
	base?: FormulaBase,
): string | undefined {
	try {
		return decode(new Cursor(rgce, 'a formula'), new Cursor(extra, 'a formula'), context, base);
	} catch {
		return undefined;
	}
}

function decode(
	reader: Cursor,
	extra: Cursor,
	context: FormulaContext,
	base: FormulaBase | undefined,
): string | undefined {
	const stack: string[] = [];
	let work = 0;
	let space = '';
	let closeSpace = '';
	const note = (text: string) => {
		work += text.length + 1;
		if (text.length > MAX_CHARS || work > MAX_WORK) throw new Unsupported();
		return text;
	};
	const pop = () => {
		const value = stack.pop();
		if (value === undefined) throw new Unsupported();
		return value;
	};
	const push = (text: string) => {
		stack.push(note(space + text));
		space = '';
	};
	const call = (name: string, argc: number) => {
		const args: string[] = [];
		for (let i = 0; i < argc; i++) args.unshift(pop());
		let fn = name;
		if (!fn) {
			const first = args.shift();
			if (first === undefined) throw new Unsupported();
			fn = first.trim();
		}
		push(`${fn}(${args.join(',')}${closeSpace})`);
		closeSpace = '';
	};
	const prefix = (ixti: number) => {
		const sheet = context.sheetPrefix(ixti);
		if (sheet === undefined) throw new Unsupported();
		return `${sheet}!`;
	};
	const ref = (relative: boolean) => {
		const row = reader.u32();
		return loc(row, reader.u16(), relative ? base : undefined);
	};
	const area = (relative: boolean) => {
		const rows = [reader.u32(), reader.u32()] as const;
		const cols = [reader.u16(), reader.u16()] as const;
		const at = relative ? base : undefined;
		return areaText(loc(rows[0], cols[0], at), loc(rows[1], cols[1], at));
	};

	while (reader.remaining > 0) {
		const ptg = reader.u8();
		if (ptg >= 0x03 && ptg <= 0x11) {
			const right = pop();
			const left = pop();
			stack.push(note(`${left}${space}${BINARY[ptg] ?? ''}${right}`));
			space = '';
			continue;
		}
		switch (ptg) {
			case 0x12:
				push(`+${pop()}`);
				continue;
			case 0x13:
				push(`-${pop()}`);
				continue;
			case 0x14:
				stack.push(note(`${pop()}${space}%`));
				space = '';
				continue;
			case 0x15:
				push(`(${pop()}${closeSpace})`);
				closeSpace = '';
				continue;
			case 0x16:
				push('');
				continue;
			case 0x17:
				push(stringLiteral(reader.chars(reader.u16())));
				continue;
			case 0x18: {
				const reference = context.table && readTableReference(reader, context.table);
				if (!reference) return undefined;
				push(reference);
				continue;
			}
			case 0x19: {
				const kind = reader.u8();
				if (kind === 0x04) reader.skip((reader.u16() + 1) * 2);
				else if (kind === 0x40 || kind === 0x41) {
					const type = reader.u8();
					const text = (type % 2 === 1 && type < 6 ? '\n' : ' ').repeat(reader.u8());
					if (type <= 3) space += text;
					else if (type <= 5) closeSpace += text;
				} else {
					reader.skip(2);
					if (kind & 0x10) stack.push(note(`SUM(${pop()})`));
				}
				continue;
			}
			case 0x1c:
				push(BIFF_ERRORS[reader.u8()] ?? '#N/A');
				continue;
			case 0x1d:
				push(reader.u8() ? 'TRUE' : 'FALSE');
				continue;
			case 0x1e:
				push(String(reader.u16()));
				continue;
			case 0x1f:
				push(formatNumber(reader.f64()));
				continue;
		}
		if (ptg < 0x20 || ptg > 0x7f) return undefined;
		switch (ptg & 0x1f) {
			case 0x00:
				reader.skip(14);
				push(arrayConstant(extra));
				break;
			case 0x01: {
				const info = functionInfo(reader.u16());
				if (!info || info.argc < 0) return undefined;
				call(info.name, info.argc);
				break;
			}
			case 0x02: {
				const argc = reader.u8() & 0x7f;
				const id = reader.u16();
				if (id & 0x8000) return undefined;
				if (id === USER_FUNCTION) call('', argc);
				else {
					const info = functionInfo(id);
					if (!info) return undefined;
					call(info.name, argc);
				}
				break;
			}
			case 0x03: {
				const name = context.name(reader.u32());
				if (name === undefined) return undefined;
				push(name);
				break;
			}
			case 0x04:
			case 0x0c:
				push(cellText(ref((ptg & 0x1f) === 0x0c)));
				break;
			case 0x05:
			case 0x0d:
				push(area((ptg & 0x1f) === 0x0d));
				break;
			case 0x06: // PtgMemArea: the header, then its cached areas in the extra data.
				reader.skip(6);
				extra.skip(extra.u32() * 16);
				break;
			case 0x07:
			case 0x08:
				reader.skip(6);
				break;
			case 0x09:
				reader.skip(2);
				break;
			case 0x0a:
				reader.skip(6);
				push('#REF!');
				break;
			case 0x0b:
				reader.skip(12);
				push('#REF!');
				break;
			case 0x19: {
				const ixti = reader.u16();
				const name = context.nameX(ixti, reader.u32());
				if (name === undefined) return undefined;
				push(name);
				break;
			}
			case 0x1a: {
				const sheet = prefix(reader.u16());
				push(sheet + cellText(ref(false)));
				break;
			}
			case 0x1b: {
				const sheet = prefix(reader.u16());
				push(sheet + area(false));
				break;
			}
			case 0x1c:
				push(`${prefix(reader.u16())}#REF!`);
				reader.skip(6);
				break;
			case 0x1d:
				push(`${prefix(reader.u16())}#REF!`);
				reader.skip(12);
				break;
			default:
				return undefined;
		}
	}
	return stack.length === 1 ? stack[0] : undefined;
}

/**
 * A `PtgExp` formula (the cell belongs to a shared or array formula): the row of the formula's
 * first cell, with its column in the extra data. `undefined` for any other formula.
 */
export function expReference(rgce: Uint8Array, extra: Uint8Array): FormulaBase | undefined {
	if (rgce.length !== 5 || rgce[0] !== 0x01 || extra.length < 4) return undefined;
	const reader = new Cursor(rgce, 'a formula');
	reader.skip(1);
	const row = reader.u32();
	const col = new Cursor(extra, 'a formula').u32();
	return row <= MAX_ROW && col <= MAX_COL ? { row, col } : undefined;
}
