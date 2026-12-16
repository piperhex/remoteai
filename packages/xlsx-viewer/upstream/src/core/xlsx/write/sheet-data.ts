import { columnLabel, formatRange } from '../address';
import {
	isCellError,
	type Cell,
	type DataTable,
	type ErrorCode,
	type RowInfo,
	type Worksheet,
} from '../model';
import { RICH_ERRORS } from '../rich-values';
import { isSpilledCell } from '../formula/spill';
import { writeFormulaText } from '../read/formula-text';
import { SpillPlan } from './dynamic-array';
import type { SharedStringTable } from './shared-strings';
import type { RichValueWritePlan } from './rich-values';
import { attrs, encodeEscapes, escapeText, num } from './xml-out';

/** Excel's longest cell text. */
const MAX_CELL_TEXT = 32_767;

/** Precomputed column labels for columns 0..1023 (`A`..`AMJ`) to avoid per-cell division loops. */
const COL_LABELS: readonly string[] = Array.from({ length: 1024 }, (_, c) => columnLabel(c));
const colLabel = (col: number): string => (col < 1024 ? COL_LABELS[col]! : columnLabel(col));

export interface CellWriteContext {
	strings: SharedStringTable;
	styleCount: number;
	/** Text forced into table header cells (Excel requires headers to match column names). */
	headerText: ReadonlyMap<string, string>;
	/** Formulas forced into table totals-row cells. */
	formulas?: ReadonlyMap<string, string>;
	/** Set when a dynamic-array formula was written (the package then needs `xl/metadata.xml`). */
	dynamicArrays?: { used: boolean };
	/**
	 * The cell metadata the package will carry (see `MetadataPlan`). Without it the source
	 * `metadata.xml` is not kept, so `vm` and source `cm` indices are not written.
	 */
	metadata?: { readonly dynamicCm: number; readonly keepsSource: boolean };
	richValues?: RichValueWritePlan;
}

/** The `cm` value of the XLDAPR dynamic-array cell metadata block the writer emits. */
export const DYNAMIC_ARRAY_CM = 1;

const styleAttr = (ctx: CellWriteContext, styleId: number | undefined): number | undefined =>
	styleId && styleId > 0 && styleId < ctx.styleCount ? styleId : undefined;

/** Whether the cell can be written without separately resolving its formula or metadata. */
export function isPlainValueCell(cell: Cell): boolean {
	return (
		cell.formula === undefined &&
		!isSpilledCell(cell) &&
		cell.cellMetadata === undefined &&
		cell.valueMetadata === undefined &&
		cell.inCellPicture === undefined
	);
}

const openCellTag = (
	r: string,
	s: number | undefined,
	t: string | undefined,
	cm: number | undefined,
	vm: number | undefined,
): string => {
	let tag = `<c r="${r}"`;
	if (s !== undefined) tag += ` s="${s}"`;
	if (t !== undefined) tag += ` t="${t}"`;
	if (cm !== undefined) tag += ` cm="${cm}"`;
	if (vm !== undefined) tag += ` vm="${vm}"`;
	return tag;
};

function cellXml(
	ctx: CellWriteContext,
	spills: SpillPlan,
	source: Cell,
	row: number,
	col: number,
	rowNum: number,
	hasHeaders: boolean,
	hasFormulas: boolean,
	dataTable?: DataTable,
): string {
	// Fast path for plain value cells (numbers and plain shared strings) with no formula,
	// forced header/formula, dataTable, spill marker, or metadata.
	if (!hasHeaders && !hasFormulas && !dataTable && isPlainValueCell(source)) {
		const raw = source.value;
		const sid = source.styleId;
		const s = sid && sid > 0 && sid < ctx.styleCount ? sid : undefined;
		const colStr = colLabel(col);
		if (typeof raw === 'number' && Number.isFinite(raw)) {
			const valStr = Object.is(raw, -0) ? '0' : String(raw);
			return s !== undefined
				? `<c r="${colStr}${rowNum}" s="${s}"><v>${valStr}</v></c>`
				: `<c r="${colStr}${rowNum}"><v>${valStr}</v></c>`;
		}
		if (
			typeof raw === 'string' &&
			raw.length <= MAX_CELL_TEXT &&
			source.richText === undefined &&
			source.phonetic === undefined
		) {
			const id = ctx.strings.id(raw);
			return s !== undefined
				? `<c r="${colStr}${rowNum}" s="${s}" t="s"><v>${id}</v></c>`
				: `<c r="${colStr}${rowNum}" t="s"><v>${id}</v></c>`;
		}
	}
	const key = hasHeaders || hasFormulas ? `${row}:${col}` : '';
	const forced = hasFormulas ? ctx.formulas?.get(key) : undefined;
	const cell: Cell = forced ? { ...source, formula: forced } : source;
	const r = `${colLabel(col)}${rowNum}`;
	// Explicitly formatted blanks still contribute to the saved used range, even at style zero.
	const s = cell.value === null && cell.styleId === 0 ? 0 : styleAttr(ctx, cell.styleId);
	if (hasHeaders) {
		const header = ctx.headerText.get(key);
		if (header !== undefined)
			return `${openCellTag(r, s, 's', undefined, undefined)}><v>${ctx.strings.id(header)}</v></c>`;
	}
	const spilled = isSpilledCell(source);
	// A spilled value is written only inside the range its anchor records (as Excel does).
	if (spilled && !forced && !spills.covered(source, row, col))
		return `${openCellTag(r, s, undefined, undefined, undefined)}/>`;
	let f = '';
	let cm: number | undefined;
	if (dataTable)
		f = `<f${attrs({ t: 'dataTable', ref: formatRange(dataTable.ref), dt2D: dataTable.dt2D, dtr: dataTable.dtr, r1: dataTable.r1, r2: dataTable.r2, del1: dataTable.del1, del2: dataTable.del2 })}/>`;
	else if (cell.formula) {
		const formula = escapeText(writeFormulaText(cell.formula));
		const dynamic = forced ? undefined : spills.dynamicRange(cell, row, col);
		if (dynamic) {
			cm = ctx.metadata?.dynamicCm ?? DYNAMIC_ARRAY_CM;
			if (ctx.dynamicArrays) ctx.dynamicArrays.used = true;
			f = `<f t="array" ref="${formatRange(dynamic)}" aca="false">${formula}</f>`;
		} else
			f = cell.arrayRange
				? `<f t="array" ref="${formatRange(cell.arrayRange)}">${formula}</f>`
				: `<f>${formula}</f>`;
	}
	const rawValue = cell.value;
	const value = isCellError(rawValue) && rawValue.error === '#BUSY!' ? null : rawValue;
	let t: string | undefined;
	let v = '';
	if (typeof value === 'number') {
		if (Number.isFinite(value)) v = num(value);
		else {
			t = 'e';
			v = '#NUM!';
		}
	} else if (typeof value === 'boolean') {
		t = 'b';
		v = value ? '1' : '0';
	} else if (typeof value === 'string') {
		const text = value.length > MAX_CELL_TEXT ? value.slice(0, MAX_CELL_TEXT) : value;
		// Spill followers cache formula results too; Excel rejects shared-string IDs here.
		if (cell.formula || spilled) {
			t = 'str';
			v = escapeText(encodeEscapes(text));
		} else {
			t = 's';
			v = String(ctx.strings.id(text, cell.richText, cell.phonetic));
		}
	} else if (isCellError(value)) {
		t = 'e';
		v = storedError(value.error);
	}
	if (!f && !v && t !== 'str') return `${openCellTag(r, s, undefined, undefined, undefined)}/>`;
	const keeps = ctx.metadata?.keepsSource === true;
	if (cm === undefined && keeps) cm = cell.cellMetadata;
	// Rich values are stored on error cells (`#VALUE!`); a typed value no longer refers to one.
	const errorId = isCellError(value) ? RICH_ERRORS.get(value.error) : undefined;
	const sourceVm = keeps && isCellError(value) ? cell.valueMetadata : undefined;
	const vm =
		cell.inCellPicture && ctx.richValues
			? ctx.richValues.add({ kind: 'picture', picture: cell.inCellPicture })
			: (sourceVm ?? (errorId ? ctx.richValues?.add({ kind: 'error', id: errorId }) : undefined));
	const head = openCellTag(r, s, t, cm, vm);
	return t === 'str' || v ? `${head}>${f}<v>${v}</v></c>` : `${head}>${f}</c>`;
}

/**
 * Error codes the file format stores. Excel writes `#SPILL!`, `#CALC!` and the external image
 * errors as `#VALUE!` plus an `_error` rich value (see `RICH_ERRORS`) and refuses a cell holding
 * them as text.
 */
const storedError = (code: ErrorCode): string => (RICH_ERRORS.has(code) ? '#VALUE!' : code);

function rowAttrs(ctx: CellWriteContext, row: number, info: RowInfo | undefined): string {
	if (!info) return ` r="${row + 1}"`;
	const s = styleAttr(ctx, info.styleId);
	return attrs({
		r: row + 1,
		s,
		customFormat: s !== undefined ? true : undefined,
		ht: info.height,
		hidden: info.hidden || undefined,
		customHeight: info.customHeight || undefined,
		outlineLevel: info.outlineLevel || undefined,
		collapsed: info.collapsed || undefined,
		thickTop: info.thickTop || undefined,
		thickBot: info.thickBot || undefined,
	});
}

/** Whether a numeric map's keys are already strictly ascending (typical for loaded/built sheets). */
function keysAscending(map: ReadonlyMap<number, unknown>): boolean {
	let prev = -Infinity;
	for (const k of map.keys()) {
		if (k <= prev) return false;
		prev = k;
	}
	return true;
}

const EMPTY_CELL: Cell = { value: null };

/** `<sheetData>` in row and column order. */
export function sheetDataXml(ctx: CellWriteContext, sheet: Worksheet): string {
	const hasHeaders = ctx.headerText.size > 0;
	const hasFormulas = (ctx.formulas?.size ?? 0) > 0;
	const headerCols = new Map<number, number[]>();
	if (hasHeaders) {
		for (const key of ctx.headerText.keys()) {
			const sep = key.indexOf(':');
			const row = Number(key.slice(0, sep));
			const col = Number(key.slice(sep + 1));
			const list = headerCols.get(row);
			if (list) list.push(col);
			else headerCols.set(row, [col]);
		}
	}
	if (hasFormulas && ctx.formulas) {
		for (const key of ctx.formulas.keys()) {
			const sep = key.indexOf(':');
			const row = Number(key.slice(0, sep));
			const col = Number(key.slice(sep + 1));
			const list = headerCols.get(row);
			if (list) list.push(col);
			else headerCols.set(row, [col]);
		}
	}
	let rows: Iterable<number>;
	if (sheet.rowInfo.size === 0 && headerCols.size === 0) {
		rows = keysAscending(sheet.rows)
			? sheet.rows.keys()
			: Array.from(sheet.rows.keys()).sort((a, b) => a - b);
	} else {
		const rowSet = new Set<number>(sheet.rows.keys());
		for (const r of sheet.rowInfo.keys()) rowSet.add(r);
		for (const r of headerCols.keys()) rowSet.add(r);
		rows = Array.from(rowSet).sort((a, b) => a - b);
	}
	const spills = new SpillPlan(sheet);
	const tables = new Map<string, DataTable>();
	for (const table of sheet.dataTables ?? [])
		tables.set(`${table.ref.start.row}:${table.ref.start.col}`, table);
	const hasTables = tables.size > 0;
	const chunks: string[] = [];
	for (const row of rows) {
		const cells = sheet.rows.get(row);
		const info = sheet.rowInfo.get(row);
		const extra = headerCols.size > 0 ? headerCols.get(row) : undefined;
		const rowNum = row + 1;
		let body = '';
		if (!extra) {
			if (cells && cells.size > 0) {
				if (keysAscending(cells)) {
					for (const [col, cell] of cells) {
						const dt = hasTables ? tables.get(`${row}:${col}`) : undefined;
						body += cellXml(ctx, spills, cell, row, col, rowNum, hasHeaders, hasFormulas, dt);
					}
				} else {
					const sortedCols = Array.from(cells.keys()).sort((a, b) => a - b);
					for (const col of sortedCols) {
						const dt = hasTables ? tables.get(`${row}:${col}`) : undefined;
						body += cellXml(
							ctx,
							spills,
							cells.get(col) ?? EMPTY_CELL,
							row,
							col,
							rowNum,
							hasHeaders,
							hasFormulas,
							dt,
						);
					}
				}
			}
		} else {
			const colSet = new Set<number>(cells?.keys());
			for (const c of extra) colSet.add(c);
			const sortedCols = Array.from(colSet).sort((a, b) => a - b);
			for (const col of sortedCols) {
				const dt = hasTables ? tables.get(`${row}:${col}`) : undefined;
				body += cellXml(
					ctx,
					spills,
					cells?.get(col) ?? EMPTY_CELL,
					row,
					col,
					rowNum,
					hasHeaders,
					hasFormulas,
					dt,
				);
			}
		}
		if (!body && !info) continue;
		chunks.push(
			body ? `<row${rowAttrs(ctx, row, info)}>${body}</row>` : `<row${rowAttrs(ctx, row, info)}/>`,
		);
	}
	return chunks.length ? `<sheetData>${chunks.join('')}</sheetData>` : '<sheetData/>';
}
