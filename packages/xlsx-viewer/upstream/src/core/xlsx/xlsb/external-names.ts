// [MS-XLSB] EXTERNNAME. A supporting name can only contain a short cell or area
// reference or an error. It does not use the regular workbook formula bytecode.
import { columnLabel } from '../address';
import { prefixText, safeTokens } from '../formula/ref-text';
import type { ExternalDefinedName } from '../model';
import { escapeAttr } from '../write/xml-out';
import { RT } from './ids';
import { Cursor, XlsbError, type XlsbRecord } from './records';

function corner(row: number, flags: number): string | undefined {
	const col = flags & 0x3fff;
	if (col > 255) return;
	return `${flags & 0x4000 ? '' : '$'}${columnLabel(col)}${flags & 0x8000 ? '' : '$'}${row + 1}`;
}

function reference(cursor: Cursor, sheets: readonly string[], book: string): string | undefined {
	const type = cursor.u8();
	if (type === 0x1c) return cursor.u8() === 0x17 ? '#REF!' : undefined;
	if (type < 0x3a || type > 0x3d) return;
	const first = cursor.u16();
	const last = cursor.u16();
	const area = (type & 1) !== 0;
	if (type >= 0x3c || first === 0xffff || last === 0xffff) {
		cursor.skip(area ? 8 : 4);
		return '#REF!';
	}
	const sheet = sheets[first];
	const sheet2 = sheets[last];
	if (!sheet || !sheet2) return;
	const prefix = prefixText({ text: '', book, sheet, ...(first === last ? {} : { sheet2 }) });
	const row = cursor.u16();
	const endRow = area ? cursor.u16() : row;
	const start = corner(row, cursor.u16());
	if (!start) return;
	if (!area) return prefix + start;
	const end = corner(endRow, cursor.u16());
	return end && `${prefix}${start}:${end}`;
}

export function readExternalName(
	records: readonly XlsbRecord[],
	at: number,
	path: string,
	sheets: readonly string[],
	book: string,
): ExternalDefinedName | undefined {
	const fmla = records[at + 1];
	const bits = records[at + 2];
	const end = records[at + 3];
	if (
		fmla?.type !== RT.supNameFmla ||
		bits?.type !== RT.supNameBits ||
		end?.type !== RT.supNameEnd ||
		end.data.length ||
		bits.data.length !== 7
	)
		return;
	try {
		const start = new Cursor(records[at]!.data, path);
		const label = start.wide();
		if (!label || label.length > 255 || start.remaining) return;
		const properties = new Cursor(bits.data, path);
		const builtin = properties.u16() & 1;
		const scope = properties.u32();
		if (scope > sheets.length) return;
		const name = builtin && !/^_xlnm\./i.test(label) ? `_xlnm.${label}` : label;
		const tokens = safeTokens(name);
		if (
			tokens?.length !== 1 ||
			tokens[0]?.kind !== 'name' ||
			tokens[0].prefix ||
			tokens[0].text !== name
		)
			return;
		const item: ExternalDefinedName = { name };
		if (scope) item.sheetId = scope - 1;
		const cursor = new Cursor(fmla.data, path);
		const size = cursor.u32();
		if (size !== cursor.remaining) return;
		if (size) {
			const refersTo = reference(cursor, sheets, book);
			if (!refersTo || cursor.remaining) return;
			item.refersTo = refersTo;
		}
		return item;
	} catch (error) {
		if (!(error instanceof XlsbError)) throw error;
		return undefined;
	}
}

export function projectExternalNames(
	names: readonly (ExternalDefinedName | undefined)[],
	sheets: readonly string[],
	book: string,
	qualified: Map<number, string>,
): ExternalDefinedName[] {
	const keys = new Map<string, number>();
	for (const [i, item] of names.entries()) {
		if (!item) continue;
		const key = `${item.sheetId ?? ''}:${item.name.toLowerCase()}`;
		keys.set(key, keys.has(key) ? -1 : i);
	}
	const out: ExternalDefinedName[] = [];
	for (const i of keys.values()) {
		if (i < 0) continue;
		const item = names[i]!;
		const scope =
			item.sheetId === undefined
				? `[${book}]!`
				: prefixText({ book, sheet: sheets[item.sheetId]!, text: '' });
		qualified.set(i + 1, scope + item.name);
		out.push(item);
	}
	return out;
}

export function externalNamesXml(names: readonly ExternalDefinedName[] | undefined): string {
	if (!names?.length) return '';
	return (
		'<definedNames>' +
		names
			.map(({ name, sheetId, refersTo }) => {
				const scope = sheetId === undefined ? '' : ` sheetId="${sheetId}"`;
				const target = refersTo === undefined ? '' : ` refersTo="${escapeAttr(refersTo)}"`;
				return `<definedName name="${escapeAttr(name)}"${scope}${target}/>`;
			})
			.join('') +
		'</definedNames>'
	);
}
