import { boundingStart, type CellAddress } from '../address';
import type { DataValidation } from '../model';
import { decodeFormula, readListReference, type FormulaContext } from './formula';
import { stripFuturePrefixes } from '../read/formula-text';
import { RT } from './ids';
import { Cursor, onGrid } from './records';
import { toRange } from './sheet-props';

const VALIDATION_MESSAGES = [
	['errorTitle', 32],
	['error', 225],
	['promptTitle', 32],
	['prompt', 255],
] as const;

type ValidationMessages = Pick<DataValidation, (typeof VALIDATION_MESSAGES)[number][0]>;

function readValidationMessages(cursor: Cursor): ValidationMessages | undefined {
	const messages: ValidationMessages = {};
	for (const [key, maxLength] of VALIDATION_MESSAGES) {
		if (cursor.remaining < 4) return undefined;
		const length = cursor.u32();
		if (length === 0xffffffff) continue;
		if (length > maxLength || length * 2 > cursor.remaining) return undefined;
		const text = cursor.chars(length);
		if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text))
			return undefined;
		messages[key] = text;
	}
	return messages;
}

const TYPES = ['none', 'whole', 'decimal', 'list', 'date', 'time', 'textLength', 'custom'] as const;
export const COMPARISON_OPERATORS = [
	'between',
	'notBetween',
	'equal',
	'notEqual',
	'greaterThan',
	'lessThan',
	'greaterThanOrEqual',
	'lessThanOrEqual',
] as const;

// DVParsedFormula ([MS-XLSB] 2.5.98.8). Empty slots still have both lengths.
function operand(
	cursor: Cursor,
	context: FormulaContext,
	base: CellAddress,
	required: boolean,
	list: boolean,
): string | undefined {
	if (cursor.remaining < 8) return undefined;
	const size = cursor.u32();
	if (size > 16384 || size + 4 > cursor.remaining || (size !== 0) !== required) return undefined;
	const tokens = cursor.bytes(size);
	if (cursor.u32() !== 0) return undefined;
	if (!required) return '';
	if (list && (tokens[0] === 0x24 || tokens[0] === 0x25)) {
		const ref = new Cursor(tokens, 'BrtDVal.formula1');
		const token = ref.u8();
		if (ref.remaining === (token === 0x24 ? 6 : 12)) return readListReference(ref, token);
	}
	if (list && tokens[0] === 0x17 && size >= 3) {
		const value = new Cursor(tokens, 'BrtDVal.formula1');
		value.skip(1);
		const length = value.u16();
		if (length * 2 === value.remaining) {
			if (!length || length > 255) return undefined;
			const choices = value.chars(length);
			if (/["\u0000-\u001f\ud800-\udfff\ufffe\uffff]/u.test(choices)) return undefined;
			return `"${choices}"`;
		}
	}
	const text = decodeFormula(tokens, new Uint8Array(), context, base);
	if (!text || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/u.test(text))
		return undefined;
	return stripFuturePrefixes(text);
}

function readRule(cursor: Cursor, context: FormulaContext): DataValidation | undefined {
	if (cursor.remaining < 40) return undefined;
	const flags = cursor.u32();
	const alert = (flags >>> 4) & 7;
	const type = TYPES[flags & 0xf];
	if (!type || (flags & 0x3fc00) !== 0 || alert > 2) return undefined;
	const compare = type !== 'none' && type !== 'list' && type !== 'custom';
	const operator = compare ? COMPARISON_OPERATORS[(flags >>> 20) & 0xf] : undefined;
	if (compare && !operator) return undefined;
	const count = cursor.u32();
	if (!count || count >= 8192 || cursor.remaining < count * 16 + 32) return undefined;
	const ranges: DataValidation['ranges'] = [];
	for (let i = 0; i < count; i++) {
		const range = cursor.rfx();
		if (!onGrid(range)) return undefined;
		ranges.push(toRange(range));
	}
	const messages = readValidationMessages(cursor);
	const base = boundingStart(ranges);
	if (!messages || !base) return undefined;
	const formula1 = operand(cursor, context, base, type !== 'none', type === 'list');
	const between = operator === 'between' || operator === 'notBetween';
	const formula2 = operand(cursor, context, base, between, false);
	if (formula1 === undefined || formula2 === undefined || cursor.remaining) return undefined;
	return {
		type,
		ranges,
		...(operator && operator !== 'between' ? { operator } : {}),
		...(formula1 ? { formula1 } : {}),
		...(formula2 ? { formula2 } : {}),
		...(type === 'list' ? { showDropDown: (flags & 0x200) === 0 } : {}),
		...messages,
		...(alert === 1 ? { errorStyle: 'warning' } : alert === 2 ? { errorStyle: 'information' } : {}),
		...(flags & 0x100 ? { allowBlank: true } : {}),
		...(flags & 0x40000 ? { showInputMessage: true } : {}),
		...(flags & 0x80000 ? { showErrorMessage: true } : {}),
	};
}

type UidStep = 'none' | 'begin' | 'uid' | 'end';

/** Publish a collection only once its count, options and all contained records match. */
export class SheetValidations {
	private pending:
		| {
				count: number;
				seen: number;
				rules: DataValidation[];
				uid: UidStep;
				unsupported: boolean;
		  }
		| undefined;
	private lost = false;

	constructor(
		private readonly output: DataValidation[],
		private readonly context: FormulaContext,
	) {}

	get incomplete(): boolean {
		return this.lost || this.pending !== undefined;
	}

	read(type: number, cursor: Cursor): void {
		const current = this.pending;
		if (type === RT.beginDVals && !current) {
			if (cursor.remaining !== 18) {
				this.lost = true;
				return;
			}
			const promptSettings = cursor.u16();
			cursor.skip(12); // prompt window position and obsolete unused field
			const count = cursor.u32();
			this.pending = {
				count,
				seen: 0,
				rules: [],
				uid: 'none',
				unsupported: promptSettings !== 0 || count > 65534,
			};
			return;
		}
		if (!current) return;
		if (type === RT.endDVals) {
			if (
				current.unsupported ||
				current.uid !== 'none' ||
				current.seen !== current.count ||
				cursor.remaining !== 0
			)
				this.lost = true;
			else for (const rule of current.rules) this.output.push(rule);
			this.pending = undefined;
			return;
		}
		if (current.unsupported) return;
		if (type === RT.frtBegin && current.uid === 'none' && cursor.remaining === 6)
			current.uid = 'begin';
		else if (type === RT.uid && current.uid === 'begin' && cursor.remaining === 16)
			current.uid = 'uid';
		else if (type === RT.frtEnd && current.uid === 'uid' && cursor.remaining === 0)
			current.uid = 'end';
		else if (
			type === RT.dVal &&
			(current.uid === 'none' || current.uid === 'end') &&
			current.seen < current.count
		) {
			current.uid = 'none';
			current.seen++;
			const rule = readRule(cursor, this.context);
			if (rule) current.rules.push(rule);
			else this.lost = true;
		} else current.unsupported = true;
	}
}
