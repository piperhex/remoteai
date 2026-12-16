/**
 * Keeps the Excel tables of a worksheet consistent with cells the chart write-back changed. Word
 * and PowerPoint put a chart's data in a table (`Table1` over `A1:D5`); Excel repairs a table
 * whose column names differ from its header cells, so a renamed series renames its column, and a
 * structural edit instead gets a new sheet. Never grow an unrelated table by proximity.
 *
 * @module chart/workbook/tables
 */
import type JSZip from 'jszip';
import { parseRelationships, relationshipsPartFor, resolvePartPath } from '../../opc/relationships';
import { buildXml, parseXml, type XmlDocument, type XmlElement } from '../../xml/index';
import { formatCellAddress, parseCellAddress, type CellAddress } from './cellref';
import { decodeXstring, encodeXstring } from '../../xml/xstring';
import { sharedStringItems } from './parts';
import {
	childNamed,
	childrenNamed,
	stringItemText,
	worksheetData,
	type ChartCellWrite,
} from './sheet-cells';

export interface SyncTableMeta {
	seriesCount?: number | undefined;
	removedRowCount?: number | undefined;
}

interface Box {
	start: CellAddress;
	end: CellAddress;
}

function parseBox(ref: string | null): Box | undefined {
	const [from, to] = (ref ?? '').split(':');
	const start = from ? parseCellAddress(from) : undefined;
	const end = to ? parseCellAddress(to) : start;
	return start && end ? { start, end } : undefined;
}

const formatBox = (box: Box) => `${formatCellAddress(box.start)}:${formatCellAddress(box.end)}`;

/** The text a cell shows. */
export function worksheetCellText(
	doc: XmlDocument,
	ref: string,
	shared: readonly string[],
): string {
	for (const row of childrenNamed(worksheetData(doc), 'row'))
		for (const cell of childrenNamed(row, 'c')) {
			if (cell.getAttribute('r') !== ref) continue;
			return cellText(cell, shared);
		}
	return '';
}

/** Display a single literal or cached result without its phonetic guides. */
export function cellText(cell: XmlElement, shared: readonly string[]): string {
	const type = cell.getAttribute('t');
	const value = childNamed(cell, 'v')?.textContent ?? '';
	if (type === 's') return /^\d+$/.test(value) ? (shared[Number(value)] ?? '') : '';
	if (type === 'inlineStr') return stringItemText(childNamed(cell, 'is')) ?? '';
	return type === 'str' ? decodeXstring(value) : value;
}

/** Only a write to an existing header can change a table. Data cells and
 * adjacent ranges do not grant permission to resize it or discard columns. */
function syncTable(table: XmlElement, writes: ReadonlyMap<string, string>): boolean {
	const box = parseBox(table.getAttribute('ref'));
	const columns = childNamed(table, 'tableColumns');
	if (!box || !columns || table.getAttribute('headerRowCount') === '0') return false;
	const list = childrenNamed(columns, 'tableColumn');
	const used = new Set<string>();
	let changed = false;
	for (const [index, column] of list.entries()) {
		const col = box.start.col + index;
		const ref = formatCellAddress({ col, row: box.start.row });
		const current = decodeXstring(column.getAttribute('name') ?? '');
		const name = writes.get(ref) ?? current;
		if (writes.has(ref) && (!name.trim() || name.length > 255))
			throw new Error('Invalid chart table header.');
		if (used.has(name.toLowerCase())) throw new Error('Duplicate chart table header.');
		used.add(name.toLowerCase());
		if (name !== current) {
			if (col > box.end.col) throw new Error('Chart table columns do not match its range.');
			column.setAttribute('name', encodeXstring(name, { carriageReturn: true }));
			changed = true;
		}
	}
	return changed;
}

/**
 * Brings every table of the worksheet `sheetPath` (already holding `writes`) in line with them,
 * and widens the worksheet's `dimension` over the written cells.
 */
export async function syncWorksheetTables(
	zip: JSZip,
	sheetPath: string,
	doc: XmlDocument,
	writes: readonly ChartCellWrite[],
	_shared: readonly string[],
	meta?: SyncTableMeta,
): Promise<boolean> {
	if (meta?.removedRowCount || meta?.seriesCount !== undefined)
		throw new Error('Structural chart edits need a separate data worksheet.');
	const values = new Map(writes.map((write) => [write.ref, write.value]));
	const dimension = childNamed(doc.documentElement ?? undefined, 'dimension');
	const area = parseBox(dimension?.getAttribute('ref') ?? null);
	if (dimension && area) {
		for (const cell of [...values.keys()].flatMap((ref) => parseCellAddress(ref) ?? [])) {
			area.start = {
				col: Math.min(area.start.col, cell.col),
				row: Math.min(area.start.row, cell.row),
			};
			area.end = { col: Math.max(area.end.col, cell.col), row: Math.max(area.end.row, cell.row) };
		}
		dimension.setAttribute('ref', formatBox(area));
	}
	let changed = false;
	const rels = parseRelationships(await zip.file(relationshipsPartFor(sheetPath))?.async('string'));
	for (const rel of rels.values()) {
		if (rel.mode === 'External' || !rel.type.endsWith('/table')) continue;
		const path = resolvePartPath(sheetPath, rel.target);
		const xml = await zip.file(path)?.async('string');
		if (!xml) continue;
		const tableDoc = parseXml(xml, { label: 'Table' });
		const table = tableDoc.documentElement;
		if (table && syncTable(table, values)) {
			zip.file(path, buildXml(tableDoc));
			changed = true;
		}
	}
	return changed;
}

/** The texts of the workbook's shared strings, in index order (rich runs joined). */
export async function sharedStringTexts(zip: JSZip): Promise<string[]> {
	return (await sharedStringItems(zip)).map((item) => stringItemText(item) ?? '');
}
