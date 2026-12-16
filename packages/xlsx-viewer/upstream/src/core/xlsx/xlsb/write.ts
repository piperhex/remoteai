import { openZip } from '../../opc/zip-limits';
import type { VbaProjectModel } from '../../vba/project';
import { generateZipIncremental, snapshotZipForIncrementalSave } from '../../opc/zip-save';
import { binaryChanges, type BinaryChange } from '../binary-changes';
import { MAX_COL, MAX_ROW, cellKey } from '../address';
import type { Workbook } from '../model';
import { checkDataXml, zipLimitsFor } from '../read/limits';
import { RT } from './ids';
import { readBinaryWorkbook } from './read';
import { Cursor, readRecords } from './records';
import type { BinaryPackage } from './source';
import { SharedStringEdits } from './write-strings';
import { CellRecordChanges } from './write-offsets';
import { RowInsertions } from './write-row';
import { RowDescent } from './write-row-descent';
import { cellRecord } from './write-record';
import { binarySettings, type LayoutEdits } from './write-settings';
import { patchColumns } from './write-dimensions';
import { patchPanes } from './write-panes';
import { requireBinaryOwners } from './write-owners';
import { newCellRecord, replaceCellRecord } from './write-cell';
import { SheetLinks } from './write-sheet-links';

function refuse(): never {
	throw new Error('This edit cannot be preserved in an Excel Binary Workbook copy.');
}

type Edits = Map<number, Map<number, BinaryChange>>;
type Styles = Awaited<ReturnType<typeof import('./write-styles').prepareBinaryStyles>>;

/** A Cell contains a 24-bit iStyleRef followed by flags. The fourth byte
 * belongs to the cell, including on formula and rich string records. */
function applyStyle(cell: Uint8Array, edit: BinaryChange, styles: Styles | undefined): void {
	if (edit.styleId === undefined) return;
	if (cell.length < 8 || !styles) refuse();
	const current = cell[4]! | (cell[5]! << 8) | (cell[6]! << 16);
	const xf = styles.resolve(current, edit.styleId);
	cell[4] = xf & 255;
	cell[5] = (xf >>> 8) & 255;
	cell[6] = xf >>> 16;
}

function lowerBound(sorted: readonly number[], target: number): number {
	let lo = 0;
	let hi = sorted.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (sorted[mid]! < target) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** Find edits inside shared/array formula rectangles, including cached cells
 * whose individual records look like ordinary scalar values. */
function formulaGuard(edits: Edits) {
	const rows = [...edits.keys()].sort((a, b) => a - b);
	const columns = new Map<number, number[]>();
	return ({ r1, r2, c1, c2 }: ReturnType<Cursor['rfx']>): void => {
		if (r1 > r2 || r2 > MAX_ROW || c1 > c2 || c2 > MAX_COL) refuse();
		for (let i = lowerBound(rows, r1); i < rows.length && rows[i]! <= r2; i++) {
			const row = rows[i]!;
			let cols = columns.get(row);
			if (!cols) {
				cols = [...edits.get(row)!.values()]
					.filter((edit) => !edit.styleOnly)
					.map((edit) => edit.col)
					.sort((a, b) => a - b);
				columns.set(row, cols);
			}
			const col = cols[lowerBound(cols, c1)];
			if (col !== undefined && col <= c2) refuse();
		}
	};
}

function patchSheet(
	bytes: Uint8Array,
	part: string,
	max: number,
	edits: Edits,
	strings: SharedStringEdits,
	records: CellRecordChanges,
	styles: Styles | undefined,
	sheets: SheetLinks,
	layout?: LayoutEdits,
): void {
	const seen = new Set<number>();
	let guard: ReturnType<typeof formulaGuard> | undefined;
	let row = -1;
	let inTable = false;
	let metadata = false;
	let offset = 0;
	let inserted = 0;
	const input = readRecords(bytes, part, max);
	let growth = layout?.panes ? patchPanes(input, bytes, records, layout.panes) : 0;
	if (layout?.columns) growth += patchColumns(input, bytes, records, layout.columns);
	if (input.length + growth > max) refuse();
	const additions = new RowInsertions(
		records,
		max - input.length - growth,
		(edit) => {
			const blank = new Uint8Array(8);
			new DataView(blank.buffer).setUint32(0, edit.col, true);
			applyStyle(blank, edit, styles);
			return newCellRecord(blank, edit, sheets);
		},
		edits,
		!input.some(({ type }) => cellRecord(type)),
		new RowDescent(input),
		layout?.rows,
	);
	for (const [index, { data, type }] of input.entries()) {
		const start = offset;
		offset = data.byteOffset + data.byteLength - bytes.byteOffset;
		const cursor = new Cursor(data, part);
		if (type === RT.wsDim) additions.dimension(data);
		if (inTable) inserted += additions.before(type, data, start, offset, index);
		if (type === RT.beginSheetData || type === RT.endSheetData) {
			if (inTable === (type === RT.beginSheetData) || metadata) refuse();
			inTable = type === RT.beginSheetData;
			if (inTable) records.markSheetDataStart(start);
			row = -1;
			continue;
		}
		if (!inTable) continue;
		if (type === RT.cellMeta || type === RT.valueMeta) {
			metadata = true;
			continue;
		}
		if (type === RT.rowHdr) {
			const next = cursor.u32();
			if (next <= row || next > MAX_ROW || metadata) refuse();
			records.markRowHeader(start);
			row = next;
			continue;
		}
		// BrtTable starts with an RfX too. Its cells hold cached results of
		// the what-if calculation, even when encoded as plain scalar records.
		if (type === RT.arrFmla || type === RT.shrFmla || type === RT.table) {
			guard ??= formulaGuard(edits);
			guard(cursor.rfx());
			continue;
		}
		if (!cellRecord(type)) continue;
		const tagged = metadata;
		metadata = false;
		const cells = edits.get(row);
		if (!cells) continue;
		const col = cursor.u32();
		const edit = cells.get(col);
		if (!edit) continue;
		// Only an actual, unstyled BrtCellBlank may have been omitted from the grid.
		if (edit.added && (type !== RT.cellBlank || (cursor.u32() & 0xffffff) !== 0)) refuse();

		const key = cellKey(row, col);
		if (seen.has(key) || (tagged && !edit.styleOnly)) refuse();
		applyStyle(data, edit, styles);
		if (edit.styleOnly) {
			seen.add(key);
			continue;
		}
		const replacement = replaceCellRecord(part, type, data, edit, strings, sheets);
		if (replacement) records.replace(start, offset, replacement);
		seen.add(key);
	}
	let count = 0;
	for (const cells of edits.values()) count += cells.size;
	if (inTable || !additions.complete || count !== seen.size + inserted) refuse();
}

export async function writeBinaryPackage(
	book: Workbook,
	source: BinaryPackage,
	project?: VbaProjectModel,
): Promise<Uint8Array> {
	const { original, limits, worksheets, main } = source;
	const revision = project?.editRevision;
	if (book.signatures || book.vba?.suspicious) refuse();
	const base = await readBinaryWorkbook(original, limits, false);
	if (base.signatures || base.vba?.suspicious) refuse();
	const settings = binarySettings(base, book);
	const actions = book.sheets.some((sheet) => sheet.drawings.length)
		? (await import('./write-actions')).binaryActions(base, settings.comparable, source)
		: undefined;
	const changes = binaryChanges(base, settings.comparable);
	const formulasChanged = changes.some(
		(edit) => edit.formula !== undefined || edit.replacesFormula,
	);
	if (!changes.length && !project && !settings.changed && !actions?.changed)
		return new Uint8Array(original);
	const paths = [...worksheets.values(), ...(source.chartSheets?.values() ?? [])];
	const targets = [
		main,
		...paths,
		...(source.strings ? [source.strings] : []),
		...(source.styles ? [source.styles] : []),
	];
	if (new Set(targets).size !== targets.length) refuse();
	const parts = new Map<string, Edits>();
	const layout = new Map<string, LayoutEdits>();
	for (const [tab, edits] of settings.layout) {
		const part = worksheets.get(tab);
		if (!part) refuse();
		layout.set(part, edits);
		parts.set(part, new Map());
	}
	for (const change of changes) {
		const { tab, row, col } = change;
		const path = worksheets.get(tab);
		if (!path) refuse();
		const edits = parts.get(path) ?? new Map<number, Map<number, BinaryChange>>();
		const cells = edits.get(row) ?? new Map<number, BinaryChange>();
		cells.set(col, change);
		edits.set(row, cells);
		parts.set(path, edits);
	}
	const options = zipLimitsFor(limits);
	const zip = await openZip(original, options);
	const snapshot = snapshotZipForIncrementalSave(zip, original, options);
	// A native copy needs an unambiguous original entry for every replacement.
	// Count sheet, index, shared string and project growth against one package budget.
	if (!snapshot) refuse();
	const strings = new SharedStringEdits(source.fonts);
	const resized = new Map<string, CellRecordChanges>();
	const changed = new Map<string, Uint8Array>();
	await actions?.apply(zip, changed);
	let changedProject: string | undefined;
	const ribbonOwners = new Map<string, string>();
	const finish = async () => {
		await requireBinaryOwners(zip, source, changed, changedProject, ribbonOwners);
		let size = snapshot.base.totalUncompressedBytes;
		if (formulasChanged) {
			const { invalidateCalculationChain } = await import('./write-calc-chain');
			const path = await invalidateCalculationChain(zip, main, changed, limits.maxXmlElements);
			if (path) {
				const entry = snapshot.base.entries.get(path);
				if (!entry || entry.directory) refuse();
				size -= entry.uncompressedSize;
				zip.remove(path);
			}
		}
		for (const [path, bytes] of changed) {
			const entry = snapshot.base.entries.get(path);
			if (!entry || entry.directory || bytes.length > limits.maxPartBytes) refuse();
			size += bytes.length - entry.uncompressedSize;
		}
		if (size > limits.maxTotalBytes) refuse();
		for (const [path, bytes] of changed) zip.file(path, bytes, { createFolders: false });
		const output = await generateZipIncremental(zip, snapshot);
		if (output.length > limits.maxInputBytes || revision !== project?.editRevision) refuse();
		return output;
	};
	if (project) {
		const { inspectBinaryWorkbookVba, zipPackageReader } = await import('../../opc/vba-part');
		const info = await inspectBinaryWorkbookVba(zipPackageReader(zip), main);
		const path = info.partName;
		if (
			!base.vba?.trusted ||
			base.vba.signed ||
			base.vba.suspicious ||
			!info.trusted ||
			info.suspicious ||
			info.signed ||
			!info.isPackageMain ||
			!path ||
			targets.includes(path)
		)
			refuse();
		const current = await zip.file(path)?.async('uint8array');
		if (!current || revision !== project.editRevision) refuse();
		const replacement = project.binaryWorkbookReplacement(current);
		if (project.changed) {
			changedProject = path;
			changed.set(path, replacement);
			const renames = project.qualifiedProcedureRenames(current);
			if (renames.size) {
				const { ribbonCallbackEdits } = await import('../../opc/ribbon-callbacks');
				const edits = await ribbonCallbackEdits(zipPackageReader(zip), renames);
				for (const [name, { type, xml }] of edits) {
					if (changed.has(name)) refuse();
					checkDataXml(xml, name, limits.maxXmlElements);
					ribbonOwners.set(name, type);
					changed.set(name, new TextEncoder().encode(xml));
				}
			}
		}
	}
	if (!changes.length && !settings.changed)
		return changed.size ? finish() : new Uint8Array(original);
	const styles = changes.some((edit) => edit.styleId !== undefined)
		? await (await import('./write-styles')).prepareBinaryStyles(zip, source, base, book)
		: undefined;
	const sheets = new SheetLinks(source);
	for (const [path, edits] of parts) {
		const bytes = await zip.file(path)?.async('uint8array');
		if (!bytes) refuse();
		const copy = Uint8Array.from(bytes);
		const records = new CellRecordChanges(copy, limits.maxPartBytes);
		patchSheet(
			copy,
			path,
			limits.maxXmlElements,
			edits,
			strings,
			records,
			styles,
			sheets,
			layout.get(path),
		);
		resized.set(path, records);
		changed.set(path, copy);
	}
	styles?.commit(changed);
	await settings.apply(
		zip,
		source,
		changed,
		changes.some((edit) => !edit.styleOnly),
	);
	await sheets.apply(zip, changed);
	await strings.apply(zip, source, changed);
	for (const [path, records] of resized) await records.apply(zip, source, changed, path);
	return finish();
}
