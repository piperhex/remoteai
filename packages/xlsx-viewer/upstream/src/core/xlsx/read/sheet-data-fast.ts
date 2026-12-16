// A scanner for the common shapes of `<sheetData>` rows, which builds no elements: canonical
// unprefixed rows and cells with ASCII attributes, numbers, shared strings, booleans, errors,
// formula strings and plain or shared formulas. A row in any other shape is cut out whole and
// handed to the XML reader, and scanning resumes after it, so one unusual row no longer sends
// the rest of the sheet down the slow path. Markup that cannot be cut safely (a comment, CDATA,
// a processing instruction or a row whose end is unclear) stops the scan: the XML reader then
// takes everything from that row on, as before.
import { MAX_ROW } from '../address';
import type { Cell, RowInfo } from '../model';
import type { CellContext } from './sheet-data';
import {
	ATTRS,
	SPACE,
	anyCell,
	attributes,
	bool,
	canonicalCell,
	found,
	num,
	plainCell,
	readValue,
	styleOf,
} from './sheet-data-fast-cell';

/** What the scanner hands back to the sheet data reader. */
export interface FastRowSink {
	/** A row read here: its index, cells and row info. */
	row(row: number, cells: Map<number, Cell>, info: RowInfo | undefined): void;
	/**
	 * Applies a formula's text to a cell: a shared one (`si`) through its master, which the reader
	 * keeps, else a plain one.
	 */
	formula(cell: Cell, row: number, col: number, si: string | undefined, text: string): void;
	/** One row, `data.slice(start, end)`, for the XML reader. */
	slow(start: number, end: number): void;
}

const ROW_TAG = new RegExp(`${SPACE}*<row${ATTRS}${SPACE}*(/?)>`, 'y');
const PLAIN_ROW_TAG =
	/[ \t\r\n]*<row r="([1-9]\d{0,6})"(?: spans="[1-9]\d{0,4}:[1-9]\d{0,4}")?(\/?)>/y;
const ANY_ROW_TAG = /[ \t\r\n]*<row(?=[ \t\r\n/>])[^<>]*?(\/?)>/y;
const ROW_CLOSE = new RegExp(`${SPACE}*</row>`, 'y');
const ROW_REF = /^[1-9]\d{0,6}$/;

/** Row attributes the XML reader reads (`readRowInfo`) or ignores (`spans`). */
const ROW_ATTRS = new Set([
	'r',
	'spans',
	's',
	'customFormat',
	'ht',
	'customHeight',
	'hidden',
	'outlineLevel',
	'collapsed',
	'thickTop',
	'thickBot',
]);

/** `readRowInfo`, from attribute text. */
function rowInfo(ctx: CellContext, attrs: Map<string, string>): RowInfo | undefined {
	const info: RowInfo = {};
	const height = num(attrs.get('ht'));
	if (height !== undefined) info.height = height;
	if (bool(attrs.get('customHeight'))) info.customHeight = true;
	if (bool(attrs.get('hidden'))) info.hidden = true;
	if (bool(attrs.get('customFormat'))) {
		const styleId = styleOf(ctx, attrs.get('s'));
		if (styleId) info.styleId = styleId;
	}
	const outline = num(attrs.get('outlineLevel'));
	if (outline) info.outlineLevel = outline;
	if (bool(attrs.get('collapsed'))) info.collapsed = true;
	if (bool(attrs.get('thickTop'))) info.thickTop = true;
	if (bool(attrs.get('thickBot'))) info.thickBot = true;
	return Object.keys(info).length ? info : undefined;
}

/** A formula cell waiting for the rest of its row to be readable. */
interface Pending {
	cell: Cell;
	col: number;
	styleId: number | undefined;
	si: string | undefined;
	text: string;
}

/**
 * Reads the cells of one row from `from` (just after its start tag) to its end tag into `cells`,
 * or returns -1 when the row needs the XML reader (`cells` is then dropped). Formulas, which may
 * warn or set shared masters, apply only once the whole row has been read.
 */
function readCells(
	data: string,
	from: number,
	ctx: CellContext,
	row: number,
	cells: Map<number, Cell>,
	sink: FastRowSink,
): number {
	const rowText = String(row + 1);
	let pending: Pending[] | undefined;
	let lastCol = -1;
	let at = from;
	for (;;) {
		if (
			!plainCell(data, at, ctx, rowText, found) &&
			!canonicalCell(data, at, ctx, rowText, found) &&
			!anyCell(data, at, ctx, row, found)
		) {
			ROW_CLOSE.lastIndex = at;
			if (!ROW_CLOSE.test(data)) return -1;
			at = ROW_CLOSE.lastIndex;
			break;
		}
		at = found.end;
		// Columns in order, as Excel writes them, so that no cell replaces another.
		const { col, formula, styleId } = found;
		if (col <= lastCol) return -1;
		lastCol = col;
		// From here on as `sheetDataReader.read` builds a cell.
		const cell: Cell = { value: null };
		if (styleId) cell.styleId = styleId;
		if (!readValue(ctx, found.t ?? 'n', found.raw, cell)) return -1;
		if (formula !== undefined) {
			(pending ??= []).push({ cell, col, styleId, si: found.si, text: formula });
		} else if (cell.value === null) {
			if (styleId === undefined) continue;
			cell.styleId = styleId;
		}
		cells.set(col, cell);
	}
	if (pending)
		for (const { cell, col, styleId, si, text } of pending) {
			cell.legacyFormula = true;
			sink.formula(cell, row, col, si, text);
			if (cell.formula !== undefined) continue;
			delete cell.legacyFormula;
			if (cell.value !== null) continue;
			if (styleId === undefined) cells.delete(col);
			else cell.styleId = styleId;
		}
	return at;
}

/**
 * Where the row starting at `offset` ends, for the XML reader, or undefined when that cannot be
 * told safely from the text (the scan then stops there). A cut the light reader cannot read
 * (an attribute value holding `/>`) makes it decline, and the part is then parsed whole.
 */
function rowEnd(data: string, offset: number): number | undefined {
	ANY_ROW_TAG.lastIndex = offset;
	const tag = ANY_ROW_TAG.exec(data);
	if (!tag) return undefined;
	if (tag[1]) return ANY_ROW_TAG.lastIndex;
	const close = data.indexOf('</row>', ANY_ROW_TAG.lastIndex);
	if (close < 0) return undefined;
	const content = data.slice(ANY_ROW_TAG.lastIndex, close);
	if (content.includes('<!') || content.includes('<?') || content.includes('<row'))
		return undefined;
	return close + '</row>'.length;
}

/**
 * Reads the rows of `data` (the content of `<sheetData>`), giving the rows it cannot read to
 * `sink.slow` one at a time. Returns where it stopped: the XML reader takes the rest.
 */
export function readFastSheetRows(
	data: string,
	ctx: CellContext,
	namespaces: Readonly<Record<string, string>>,
	sink: FastRowSink,
): number {
	// `x14ac:dyDescent` (on most rows Excel writes) is ignored by the XML reader too, once declared.
	const dyDescent = namespaces['x14ac'] !== undefined;
	const rowAttr = (name: string) =>
		ROW_ATTRS.has(name) || (dyDescent && name === 'x14ac:dyDescent');
	let offset = 0;
	while (offset < data.length) {
		let r: string | undefined;
		let info: RowInfo | undefined;
		let closed = false;
		let start = 0;
		// A row with only `r` and `spans` (one pattern), else with any attributes read here.
		PLAIN_ROW_TAG.lastIndex = offset;
		const plain = PLAIN_ROW_TAG.exec(data);
		if (plain) {
			r = plain[1];
			closed = !!plain[2];
			start = PLAIN_ROW_TAG.lastIndex;
		} else {
			ROW_TAG.lastIndex = offset;
			const tag = ROW_TAG.exec(data);
			const attrs = tag ? attributes(tag[1] ?? '', rowAttr) : undefined;
			if (tag && attrs) {
				r = attrs.get('r');
				info = rowInfo(ctx, attrs);
				closed = !!tag[2];
				start = ROW_TAG.lastIndex;
			}
		}
		if (r !== undefined && ROW_REF.test(r) && Number(r) - 1 <= MAX_ROW) {
			const row = Number(r) - 1;
			const cells = new Map<number, Cell>();
			const end = closed ? start : readCells(data, start, ctx, row, cells, sink);
			if (end >= 0) {
				sink.row(row, cells, info);
				offset = end;
				continue;
			}
		}
		const end = rowEnd(data, offset);
		if (end === undefined) return offset;
		sink.slow(offset, end);
		offset = end;
	}
	return offset;
}
