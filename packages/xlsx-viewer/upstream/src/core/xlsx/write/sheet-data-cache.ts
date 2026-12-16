import type { Cell, Worksheet } from '../model';
import { isPlainValueCell, sheetDataXml, type CellWriteContext } from './sheet-data';

// Only keep a serialized copy where the cell work is substantial and the extra memory bounded.
const MIN_CELLS = 2_000;
const MAX_CELLS = 100_000;
/** Longer text is truncated by the cell writer; it takes the general path. */
const MAX_PLAIN_TEXT = 32_767;

/** Fields per cell in {@link CachedSheetData.cells}. */
const STRIDE = 5;
const KIND_SCALAR = 0;
const KIND_TEXT = 1;

interface CachedSheetData {
	styleCount: number;
	/** Flat `[row, column, styleId, kind, code]` tuples, in model iteration order. */
	cells: Float64Array;
	/** The text of each string cell, in model iteration order (the `code` of a text tuple is its index). */
	texts: string[];
	/**
	 * Distinct texts in the order the writer first uses them (rows, then columns, ascending), with
	 * the shared string id each had when `xml` was built.
	 */
	unique: string[];
	ids: number[];
	xml: string;
}

const cache = new WeakMap<Worksheet, CachedSheetData>();

/** A code for numeric, Boolean or null cells whose output uses no package-wide registries. */
function scalarCode(cell: Cell): number | undefined {
	if (!isPlainValueCell(cell)) return undefined;
	const value = cell.value;
	if (value === null) return NaN;
	if (typeof value === 'boolean') return value ? Infinity : -Infinity;
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The text of a plain string cell: the one case that writes a shared string id. */
function plainText(cell: Cell): string | undefined {
	return typeof cell.value === 'string' &&
		cell.value.length <= MAX_PLAIN_TEXT &&
		isPlainValueCell(cell) &&
		cell.richText === undefined &&
		cell.phonetic === undefined
		? cell.value
		: undefined;
}

function snapshot(
	sheet: Worksheet,
): (Pick<CachedSheetData, 'cells' | 'texts'> & { order: string[] }) | undefined {
	let count = 0;
	for (const row of sheet.rows.values()) count += row.size;
	if (count < MIN_CELLS || count > MAX_CELLS) return undefined;
	const cells = new Float64Array(count * STRIDE);
	const texts: string[] = [];
	const used: [row: number, col: number, text: string][] = [];
	let offset = 0;
	let usedSorted = true;
	let prevRow = -1;
	let prevCol = -1;
	for (const [row, contents] of sheet.rows) {
		for (const [col, cell] of contents) {
			cells[offset++] = row;
			cells[offset++] = col;
			cells[offset++] = cell.styleId ?? 0;
			const text = plainText(cell);
			if (text !== undefined) {
				cells[offset++] = KIND_TEXT;
				cells[offset++] = texts.length;
				texts.push(text);
				if (usedSorted && (row < prevRow || (row === prevRow && col < prevCol))) usedSorted = false;
				prevRow = row;
				prevCol = col;
				used.push([row, col, text]);
				continue;
			}
			const code = scalarCode(cell);
			if (code === undefined) return undefined;
			cells[offset++] = KIND_SCALAR;
			cells[offset++] = code;
		}
	}
	// The writer visits rows and columns in ascending order whatever the model's map order is.
	if (!usedSorted) used.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const seen = new Set<string>();
	const order: string[] = [];
	for (let i = 0; i < used.length; i++) {
		const t = used[i]![2];
		if (!seen.has(t)) {
			seen.add(t);
			order.push(t);
		}
	}
	return { cells, texts, order };
}

function matches(sheet: Worksheet, previous: CachedSheetData): boolean {
	const { cells: values, texts } = previous;
	let offset = 0;
	let textIndex = 0;
	for (const [row, contents] of sheet.rows) {
		for (const [col, cell] of contents) {
			if (
				values[offset++] !== row ||
				values[offset++] !== col ||
				values[offset++] !== (cell.styleId ?? 0)
			)
				return false;
			const kind = values[offset++];
			if (kind === KIND_TEXT) {
				if (values[offset++] !== textIndex || texts[textIndex++] !== plainText(cell)) return false;
			} else if (!Object.is(values[offset++], scalarCode(cell))) return false;
		}
	}
	return offset === values.length;
}

/**
 * Interns the cached texts as a fresh write would. The table is checked first without changing it,
 * so a mismatch (false) leaves it untouched for the fresh write.
 */
function replayStrings(ctx: CellWriteContext, previous: CachedSheetData): boolean {
	const strings = ctx.strings;
	let next = strings.size;
	for (let i = 0; i < previous.unique.length; i++) {
		const existing = strings.peek(previous.unique[i]!);
		if (existing === undefined) {
			if (previous.ids[i] !== next++) return false;
		} else if (existing !== previous.ids[i]) return false;
	}
	const references = strings.referenceCount;
	for (const text of previous.unique) strings.id(text);
	strings.referenceCount = references + previous.texts.length;
	return true;
}

/** Reuses a plain sheet's cell XML only after checking the current mutable model. */
export function reusableSheetDataXml(ctx: CellWriteContext, sheet: Worksheet): string {
	if (ctx.headerText.size || ctx.formulas?.size || sheet.rowInfo.size || sheet.dataTables?.length) {
		cache.delete(sheet);
		return sheetDataXml(ctx, sheet);
	}
	const previous = cache.get(sheet);
	if (previous?.styleCount === ctx.styleCount && matches(sheet, previous)) {
		// The XML holds shared string ids, which are only valid when the table assigns the same ones.
		if (replayStrings(ctx, previous)) return previous.xml;
	}
	const captured = snapshot(sheet);
	const referencesBefore = ctx.strings.referenceCount;
	const xml = sheetDataXml(ctx, sheet);
	if (!captured) {
		cache.delete(sheet);
		return xml;
	}
	// Re-intern each distinct text (already in the table) to record the id this write assigned,
	// in the order a fresh write first uses them: a replay must hand out new ids in that order.
	const unique = captured.order;
	const ids = unique.map((text) => ctx.strings.id(text));
	ctx.strings.referenceCount = referencesBefore + captured.texts.length;
	cache.set(sheet, {
		styleCount: ctx.styleCount,
		cells: captured.cells,
		texts: captured.texts,
		unique,
		ids,
		xml,
	});
	return xml;
}
