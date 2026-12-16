import { attrs, xstring } from '../write/xml-out';
import { RT } from './ids';
import { Cursor, type XlsbRecord } from './records';

const fileTypes = ['mac', 'win', 'dos'];
const qualifiers = ['doubleQuote', 'singleQuote', 'none', 'none'];
const fieldTypes = ['general', 'text', 'MDY', 'DMY', 'YMD', 'MYD', 'DYM', 'YDM', 'skip', 'EMD'];
const webFormats = ['none', 'rtf', 'all'];

/** Text import settings are stored, including fixed-width offsets and skipped
 * fields. Importing the workbook never opens the original text file. */
function textSettings(cursor: Cursor) {
	const flags = cursor.u32();
	const fileType = fileTypes[flags & 3];
	const codePage = (flags >>> 2) & 1023;
	const custom = cursor.u16();
	const firstRow = cursor.u32();
	const decimal = cursor.u8();
	const thousands = cursor.u8();
	const sourceFile = cursor.wide();
	if (!fileType || !firstRow || firstRow >= 100000000 || cursor.remaining) return;
	const set = (bit: number) => !!(flags & (1 << bit));
	const delimited = set(12);
	return attrs({
		sourceFile: xstring(sourceFile),
		firstRow,
		fileType,
		codePage: codePage < 3 ? undefined : codePage,
		delimited,
		tab: delimited && set(13),
		space: delimited && set(14),
		comma: delimited && set(15),
		semicolon: delimited && set(16),
		consecutive: set(17),
		qualifier: qualifiers[(flags >>> 18) & 3],
		prompt: set(21),
		delimiter: delimited && set(22) ? xstring(String.fromCharCode(custom)) : undefined,
		decimal: decimal ? String.fromCharCode(decimal) : undefined,
		thousands: thousands ? String.fromCharCode(thousands) : undefined,
	});
}

function webSettings(cursor: Cursor) {
	const htmlFormat = webFormats[cursor.u8()];
	const flags = cursor.u16();
	cursor.skip(1);
	const strings = cursor.u8();
	const url = strings & 4 ? cursor.wide() : undefined;
	const post = strings & 1 ? cursor.wide() : undefined;
	const editPage = strings & 2 ? cursor.wide() : undefined;
	if (!htmlFormat || cursor.remaining) return;
	return attrs({
		htmlFormat,
		url: xstring(url),
		post: xstring(post),
		editPage: xstring(editPage),
		xml: !!(flags & 1),
		sourceData: !!(flags & 2),
		parsePre: !!(flags & 4),
		consecutive: !!(flags & 8),
		firstRow: !!(flags & 16),
		xl97: !!(flags & 32),
		textDates: !!(flags & 64),
		xl2000: !!(flags & 128),
		htmlTables: !!(flags & 256),
	});
}

function field(record: XlsbRecord, path: string, text: boolean) {
	const cursor = new Cursor(record.data, path);
	if (text) {
		if (record.type !== RT.textField || cursor.remaining !== 8) return;
		const type = fieldTypes[cursor.u32()];
		const position = cursor.u32();
		if (type) return `<textField${attrs({ type, position })}/>`;
	} else if (record.type === RT.pcdiMissing && !cursor.remaining) return '<m/>';
	else if (record.type === RT.pcdiIndex && cursor.remaining === 4)
		return `<x v="${cursor.u32()}"/>`;
	else if (record.type === RT.pcdiString) {
		const v = xstring(cursor.wide());
		if (!cursor.remaining) return `<s${attrs({ v })}/>`;
	}
	return undefined;
}

export function fileSource(
	records: readonly XlsbRecord[],
	at: number,
	path: string,
	text: boolean,
) {
	const cursor = new Cursor(records[at++]!.data, path);
	const properties = text ? textSettings(cursor) : webSettings(cursor);
	if (!properties) return;
	const tag = text ? 'textPr' : 'webPr';
	let body = '';
	if (records[at]?.type === (text ? RT.beginTextFields : RT.beginWebTables)) {
		const list = new Cursor(records[at++]!.data, path);
		const count = list.u32();
		if (list.remaining || count > 16384 || count > records.length - at) return;
		const group = text ? 'textFields' : 'tables';
		for (let i = 0; i < count; i++) {
			const item = field(records[at++]!, path, text);
			if (!item) return;
			body += item;
		}
		const end = records[at++];
		if (end?.type !== (text ? RT.endTextFields : RT.endWebTables) || end.data.length) return;
		if (count) body = `<${group} count="${count}">${body}</${group}>`;
	}
	const end = records[at];
	if (end?.type !== (text ? RT.endEcText : RT.endEcWeb) || end.data.length) return;
	return { xml: `<${tag}${properties}>${body}</${tag}>`, last: at };
}
