import { BIFF_ERRORS, BINARY } from '@christophervr/ole2/legacy-excel-workbook-ptg-text';
import type { FormulaAst, RefCorner } from '../formula/ast';
import { parseFormula } from '../formula/parser';
import type { CellValue } from '../model';
import { functionInfo } from './functions';
import { RT } from './ids';
import { Cursor, MAX_COL, MAX_ROW } from './records';
import type { SheetLinks } from './write-sheet-links';
import { binaryRecord } from './write-record';
import { writeWide } from './write-rich-string';

function refuse(): never {
	throw new Error('This formula edit cannot be preserved in an Excel Binary Workbook copy.');
}

const operators = new Map(
	Object.entries(BINARY)
		.filter(([id]) => Number(id) <= 0x0e)
		.map(([id, op]) => [op, Number(id)] as const),
);
const errors = new Map(
	Object.entries(BIFF_ERRORS).map(([id, value]) => [String(value), Number(id)] as const),
);

export function binaryErrorCode(error: string): number {
	return errors.get(error) ?? refuse();
}

// Ftab: these aggregates accept reference operands. Fixed scalar functions
// below take only value operands. Never infer operand classes from arity.
const aggregates = new Set([
	'SUM',
	'AVERAGE',
	'MIN',
	'MAX',
	'COUNT',
	'COUNTA',
	'PRODUCT',
	'AND',
	'OR',
]);
const scalar = new Set([
	'ABS',
	'INT',
	'ROUND',
	'ROUNDUP',
	'ROUNDDOWN',
	'MOD',
	'SQRT',
	'SIGN',
	'POWER',
	'LEN',
	'LOWER',
	'UPPER',
	'TRIM',
	'MID',
	'NOT',
	'DATE',
	'YEAR',
	'MONTH',
	'DAY',
]);
const functions = new Map<string, { id: number; argc: number }>();
for (let id = 0; id < 369; id++) {
	const info = functionInfo(id);
	if (info && (aggregates.has(info.name) || scalar.has(info.name)))
		functions.set(info.name, { id, argc: info.argc });
}

function column(at: RefCorner): number {
	if (at.col < 0 || at.col > MAX_COL || at.row < 0 || at.row > MAX_ROW) refuse();
	return at.col | (at.colAbs ? 0 : 0x4000) | (at.rowAbs ? 0 : 0x8000);
}

/** [MS-XLSB] CellParsedFormula. Plain cell formulas store the target row and
 * column even for relative references. Only shared formulas use offsets. */
function tokens(text: string, sheets: SheetLinks): Uint8Array {
	if (!text || text.length > 8192 || /[\uD800-\uDFFF]/u.test(text)) refuse();
	const out: number[] = [];
	const word = (n: number) => out.push(n & 255, (n >>> 8) & 255);
	const row = (n: number) => {
		word(n);
		word(n >>> 16);
	};
	const emit = (node: FormulaAst, depth: number, reference = false): void => {
		if (depth > 128 || out.length >= 16384) refuse();
		switch (node.type) {
			case 'number': {
				if (!Number.isFinite(node.value) || node.value < 0) refuse();
				if (Number.isInteger(node.value) && node.value <= 65535) {
					out.push(0x1e);
					word(node.value);
				} else {
					const bytes = new Uint8Array(8);
					new DataView(bytes.buffer).setFloat64(0, node.value, true);
					out.push(0x1f, ...bytes);
				}
				return;
			}
			case 'boolean':
				out.push(0x1d, Number(node.value));
				return;
			case 'error':
				out.push(0x1c, binaryErrorCode(node.code));
				return;
			case 'string':
				if (node.value.length > 255) refuse();
				out.push(0x17);
				word(node.value.length);
				for (let i = 0; i < node.value.length; i++) word(node.value.charCodeAt(i));
				return;
			case 'ref': {
				if (node.spill || !node.ref) refuse();
				const { kind, start, end } = node.ref;
				const cell = kind === 'cell';
				if (!cell && (!reference || end.row < start.row || end.col < start.col)) refuse();
				if (node.prefix) {
					const { sheet, sheet2, book } = node.prefix;
					if (book !== undefined || !sheet || (sheet2 !== undefined && (!reference || !sheet2)))
						refuse();
					const key = sheet2 === undefined ? sheet : `${sheet}:${sheet2}`;
					// PtgRef3d / PtgArea3d store the XTI index, never the sheet ID.
					out.push(cell ? (reference ? 0x3a : 0x5a) : 0x3b);
					word(sheets.get(key.toLowerCase()) ?? refuse());
				} else out.push(cell ? (reference ? 0x24 : 0x44) : 0x25);
				if (kind === 'cell') {
					row(start.row);
					word(column(start));
				} else {
					row(start.row);
					row(end.row);
					// Whole columns have fixed row bounds, whole rows fixed columns.
					const fixed =
						kind === 'cols' ? { rowAbs: true } : kind === 'rows' ? { colAbs: true } : {};
					word(column({ ...start, ...fixed }));
					word(column({ ...end, ...fixed }));
				}
				return;
			}
			case 'binary':
				emit(node.left, depth + 1);
				emit(node.right, depth + 1);
				out.push(operators.get(node.op) ?? refuse());
				break;
			case 'unary':
			case 'percent':
				emit(node.operand, depth + 1);
				out.push(
					node.type === 'percent'
						? 0x14
						: node.op === '+'
							? 0x12
							: node.op === '-'
								? 0x13
								: refuse(),
				);
				break;
			case 'call': {
				const fn = functions.get(node.name);
				const count = node.args.length;
				const aggregate = aggregates.has(node.name);
				if (
					!fn ||
					node.rawName.toUpperCase() !== node.name ||
					(aggregate ? fn.argc !== -1 || count < 1 || count > 127 : count !== fn.argc)
				)
					refuse();
				for (const arg of node.args) emit(arg, depth + 1, aggregate);
				if (aggregate) out.push(0x42, count);
				else out.push(0x41);
				word(fn.id);
				return;
			}
			default:
				refuse();
		}
		// PtgParen keeps operator grouping when a reader reconstructs A1 text.
		if (depth) out.push(0x15);
	};
	emit(parseFormula(text), 0);
	if (!out.length || out.length > 16384) refuse();
	return Uint8Array.from(out);
}

/** A shared or array member uses PtgExp. Refuse it even when the group
 * record is missing. Extra payloads can carry arrays and cached ranges. */
export function ordinaryFormulaHeader(type: number, bytes: Uint8Array, part: string): Uint8Array {
	if (type < RT.fmlaString || type > RT.fmlaError) refuse();
	const cursor = new Cursor(bytes, part);
	const cell = cursor.bytes(8);
	if (type === RT.fmlaString) cursor.wide();
	else cursor.skip(type === RT.fmlaNum ? 8 : 1);
	cursor.skip(2);
	const code = cursor.bytes(cursor.u32());
	if (!code.length || code.length > 16384 || code[0] === 1 || cursor.u32() || cursor.remaining)
		refuse();
	return cell;
}

/** BrtFmla* requires a cache of the declared type. Do not make up a result
 * for a pending formula in a workbook with manual calculation. */
export function formulaRecord(
	cell: Uint8Array,
	text: string,
	value: CellValue,
	sheets: SheetLinks,
): Uint8Array {
	if (cell.length !== 8 || value === null) refuse();
	const code = tokens(text, sheets);
	const type =
		typeof value === 'string'
			? RT.fmlaString
			: typeof value === 'number'
				? RT.fmlaNum
				: typeof value === 'boolean'
					? RT.fmlaBool
					: RT.fmlaError;
	if (typeof value === 'string' && value.length > 32767) refuse();
	const flags =
		8 + (typeof value === 'string' ? 4 + value.length * 2 : typeof value === 'number' ? 8 : 1);
	const { bytes, data } = binaryRecord(type, flags + 10 + code.length);
	bytes.set(cell, data.byteOffset);
	if (typeof value === 'string') writeWide(data, 8, value);
	else if (typeof value === 'number') {
		if (!Number.isFinite(value)) refuse();
		data.setFloat64(8, value, true);
	} else
		data.setUint8(8, typeof value === 'boolean' ? Number(value) : binaryErrorCode(value.error));
	data.setUint16(flags, 2, true); // GrbitFmla.fAlwaysCalc
	data.setUint32(flags + 2, code.length, true);
	bytes.set(code, data.byteOffset + flags + 6); // cb = 0, no RgbExtra
	return bytes;
}
