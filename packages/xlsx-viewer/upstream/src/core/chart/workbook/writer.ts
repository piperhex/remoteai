/**
 * Writes chart-edited values back into the workbook a chart embeds (`c:externalData` pointing at
 * an `.xlsx` package part), so the product's "Edit Data in Excel" shows what the chart shows.
 *
 * A chart caches its data twice: in the chart part's `c:numCache`/`c:strCache`, and in the
 * workbook. Each series' `c:tx`, `c:cat` and `c:val` (or `c:xVal`/`c:yVal`) carries a `c:f`
 * formula naming the cells it was read from (`Sheet1!$B$2:$B$4`). This module resolves that
 * formula to a worksheet part and the cells it names, and rewrites only those cells; other
 * sheets, styles, formatting and unrelated cells are left as they are.
 *
 * Scope: a straight vector reference (one row or one column) of `cellCount` cells is written;
 * anything else (a structural change the formula was not updated for, a defined name, a
 * reference this module does not parse, a missing worksheet, a formula cell) is left as it is and
 * counted in {@link ChartWorkbookWriteResult.unresolved} for the caller to report, while the other
 * writes land. The non-atomic mode never throws on an unresolved source. Structural changes
 * require a separate sheet.
 *
 * Moved from the PowerPoint area (`pptx/core/utils/chart-xlsx-writer.ts`) and ported from the
 * `fast-xml-parser` object tree to the shared DOM (`xml` area).
 *
 * @module chart/workbook/writer
 */
import type JSZip from 'jszip';
import { openZip } from '../../opc/zip-limits';
import { dateZipEntries } from '../../opc/reproducible';
import { worksheetEntries } from './parts';
import { inspectPackageSignatures } from '../../opc/signature/package';
import { buildXml, parseXml } from '../../xml/index';
import { parseChartFormulaRange, rangeCellAddress } from './cellref';
import {
	childrenNamed,
	restoreWorksheetCells,
	writeWorksheetCells,
	type ChartCellChange,
	type ChartCellWrite,
} from './sheet-cells';
import { sharedStringTexts, syncWorksheetTables, worksheetCellText } from './tables';
import { validateAtomicChartWorkbookWrites } from './validation';

/** One cell of a chart data reference: its position in the range and its new text. */
export interface ChartWorkbookCell {
	index: number;
	/** The cell's new content; empty clears it. */
	value: string;
	/** Cached point before editing. A hole (null) can only replace a blank cell. */
	previous?: string | null;
}

/** One chart data reference (series name, categories or values) to write back. */
export interface ChartWorkbookWrite {
	/** The `c:f` formula naming the source cells (e.g. `"Sheet1!$B$2:$B$4"`). */
	formula: string;
	isNumeric: boolean;
	/** The cells to change; every other cell of the range stays as it is. */
	cells: readonly ChartWorkbookCell[];
	/** How many cells the formula names; a range of another size is not written. */
	cellCount: number;
	/** A range the chart did not own before. Allocate it on a separate sheet. */
	only?: boolean;
	/** The edited range has a different extent from its source. */
	resized?: boolean;
	removedRows?: readonly number[] | undefined;
	totalRowsBefore?: number | undefined;
	seriesCount?: number | undefined;
}

/** Every value of a whole range as cells to write. */
export const chartWorkbookCells = (values: readonly string[]): ChartWorkbookCell[] =>
	values.map((value, index) => ({ index, value }));

/** A worksheet cell a write-back changed, to put back with {@link restoreChartWorkbookCells}. */
export interface ChartWorkbookCellChange extends ChartCellChange {
	sheetPath: string;
}

/** Result of applying a batch of writes to an embedded workbook. */
export interface ChartWorkbookWriteResult {
	/** Updated xlsx bytes; present only when at least one cell changed. */
	bytes?: Uint8Array;
	/** Writes that could not be matched to worksheet cells (see the module comment). */
	unresolved: number;
	/** The cells the writes changed, with their markup before and after. */
	changes?: ChartWorkbookCellChange[];
}

export interface ChartWorkbookWriteOptions {
	/** Leave formula-backed or unsupported sources intact and report them as unresolved. */
	literalCellsOnly?: boolean;
	/** Throw instead of writing anything when any write cannot be applied exactly. */
	atomic?: boolean;
	/** With `atomic`: the cells must still hold the values the chart cache had. */
	requireCurrentValues?: boolean;
	/** Check every write as it would be applied, but return no bytes (nothing is packaged). */
	dryRun?: boolean;
}

/** A changed range needs new references. A worksheet row belongs to
 * the workbook, even when one of its cells supplies a chart point. */
export function needsChartDataSheet(writes: readonly ChartWorkbookWrite[]): boolean {
	return writes.some(
		(write) =>
			write.only || write.resized || write.removedRows?.length || write.seriesCount !== undefined,
	);
}

/** Opens an embedded package with the shared default zip limits. */
export const openEmbeddedPackage = (bytes: Uint8Array): Promise<JSZip> =>
	openZip(bytes, { label: 'Embedded workbook' });

export async function requireUnsignedChartWorkbook(zip: JSZip): Promise<void> {
	if ((await inspectPackageSignatures(zip)).hasSignatures)
		throw new Error('Editing chart data requires an unsigned copy of the embedded workbook.');
}

/** `sheet name (lower case) -> worksheet part` from `xl/workbook.xml` and its relationships. */
export async function worksheetPathsByName(zip: JSZip): Promise<Map<string, string>> {
	try {
		return new Map(
			(await worksheetEntries(zip)).map(({ name, path }) => [name.toLowerCase(), path]),
		);
	} catch {
		return new Map();
	}
}

interface ResolvedWrite {
	address: (index: number) => string;
	cells: readonly ChartWorkbookCell[];
	isNumeric: boolean;
}

/**
 * The writes to apply. An atomic batch is checked whole and throws when any write cannot be applied
 * exactly. Otherwise each write is checked on its own: one that cannot be applied (a formula or
 * protected cell, a range of another size, a missing sheet) is left out and counted unresolved, so
 * it never keeps the others from landing; writes that conflict with each other land none.
 */
async function applicableWrites(
	zip: JSZip,
	paths: ReadonlyMap<string, string>,
	writes: readonly ChartWorkbookWrite[],
	options: ChartWorkbookWriteOptions,
): Promise<readonly ChartWorkbookWrite[]> {
	const check = (batch: readonly ChartWorkbookWrite[]) =>
		validateAtomicChartWorkbookWrites(
			zip,
			paths,
			batch,
			options.requireCurrentValues ?? false,
			options.literalCellsOnly ?? !options.atomic,
		);
	if (options.atomic) {
		await check(writes);
		return writes;
	}
	try {
		await check(writes);
		return writes;
	} catch {
		const valid: ChartWorkbookWrite[] = [];
		for (const write of writes)
			try {
				await check([write]);
				valid.push(write);
			} catch {
				// Left as it is and reported as unresolved.
			}
		await check(valid);
		return valid;
	}
}

/**
 * Rewrites an embedded workbook's cells to match a chart's edited data. Without `atomic` it never
 * throws: a corrupt package, a missing worksheet or a formula it cannot resolve is counted in
 * `unresolved`, so the caller keeps the chart's cache-only edit and reports it.
 */
export async function writeChartWorkbookUpdates(
	xlsxBytes: Uint8Array,
	writes: readonly ChartWorkbookWrite[],
	options: ChartWorkbookWriteOptions = {},
): Promise<ChartWorkbookWriteResult> {
	if (writes.length === 0) return { unresolved: 0 };
	if (needsChartDataSheet(writes)) {
		if (options.atomic) throw new Error('A structural chart edit needs a separate data sheet.');
		return { unresolved: writes.length };
	}
	let zip: JSZip;
	try {
		zip = await openEmbeddedPackage(xlsxBytes);
	} catch {
		if (options.atomic)
			throw new Error('Chart label replacement requires a readable embedded workbook.');
		return { unresolved: writes.length };
	}
	const sheetPathByName = await worksheetPathsByName(zip);
	let accepted: readonly ChartWorkbookWrite[];
	try {
		await requireUnsignedChartWorkbook(zip);
		accepted = await applicableWrites(zip, sheetPathByName, writes, options);
	} catch (error) {
		if (options.atomic) throw error;
		return { unresolved: writes.length };
	}
	const writesBySheet = new Map<string, ResolvedWrite[]>();
	let unresolved = writes.length - accepted.length;
	for (const write of accepted) {
		const range = parseChartFormulaRange(write.formula);
		const sheetPath = range ? sheetPathByName.get(range.sheetName.toLowerCase()) : undefined;
		const address = range ? rangeCellAddress(range, write.cellCount) : undefined;
		if (!range || !sheetPath || !address) {
			unresolved += 1;
			continue;
		}
		const bucket = writesBySheet.get(sheetPath) ?? [];
		bucket.push({
			address,
			cells: write.cells,
			isNumeric: write.isNumeric,
		});
		writesBySheet.set(sheetPath, bucket);
	}
	const changes: ChartWorkbookCellChange[] = [];
	const shared = await sharedStringTexts(zip).catch(() => []);
	let anySheetModified = false;
	for (const [sheetPath, resolved] of writesBySheet) {
		const file = zip.file(sheetPath);
		if (!file) {
			unresolved += resolved.length;
			continue;
		}
		try {
			const doc = parseXml(await file.async('string'), { label: 'Worksheet' });
			const cellWrites: ChartCellWrite[] = resolved.flatMap((write) =>
				write.cells.map(({ index, value }) => ({
					ref: write.address(index),
					isNumeric: write.isNumeric,
					value,
				})),
			);
			const written = writeWorksheetCells(doc, cellWrites, shared);
			const tablesChanged = await syncWorksheetTables(zip, sheetPath, doc, cellWrites, shared);
			const sheetModified = written.length > 0 || tablesChanged;

			if (sheetModified) {
				if (!options.dryRun) zip.file(sheetPath, buildXml(doc));
				for (const change of written) changes.push({ sheetPath, ...change });
				anySheetModified = true;
			}
		} catch (error) {
			// A table may already be staged. Discard the entire scratch package.
			if (options.atomic) throw error;
			return { unresolved: writes.length };
		}
	}
	if (options.atomic && unresolved > 0)
		throw new Error('Chart label replacement could not update every source range.');
	if ((changes.length === 0 && !anySheetModified) || options.dryRun) return { unresolved };
	return { bytes: await packed(zip), unresolved, changes };
}

/** The workbook's bytes, every entry dated 1980-01-01 as Office writes its packages. */
const packed = (zip: JSZip) => {
	dateZipEntries(zip);
	return zip.generateAsync({
		type: 'uint8array',
		compression: 'DEFLATE',
		compressionOptions: { level: 6 },
	});
};

/**
 * Puts back the cells a write-back changed (`ChartWorkbookWriteResult.changes`) wherever they still
 * hold what it wrote, leaving every cell written since as it is. Returns the updated bytes, or
 * `undefined` when no cell was put back.
 */
export async function restoreChartWorkbookCells(
	xlsxBytes: Uint8Array,
	changes: readonly ChartWorkbookCellChange[],
): Promise<Uint8Array | undefined> {
	if (changes.length === 0) return undefined;
	const zip = await openEmbeddedPackage(xlsxBytes);
	await requireUnsignedChartWorkbook(zip);
	const worksheets = new Set((await worksheetPathsByName(zip)).values());
	const shared = await sharedStringTexts(zip).catch(() => []);
	let restored = false;
	for (const sheetPath of new Set(changes.map((change) => change.sheetPath))) {
		if (!worksheets.has(sheetPath)) continue;
		const file = zip.file(sheetPath);
		if (!file) continue;
		const doc = parseXml(await file.async('string'), { label: 'Worksheet' });
		if (childrenNamed(doc.documentElement ?? undefined, 'sheetProtection').length) continue;
		const own = changes.filter((change) => change.sheetPath === sheetPath);
		const refs = new Set(restoreWorksheetCells(doc, own));
		if (refs.size === 0) continue;
		// A restored header names its table column again, as a written one did.
		const cells = own
			.filter((change) => refs.has(change.ref) && change.before !== undefined)
			.map(({ ref }) => ({ ref, isNumeric: false, value: worksheetCellText(doc, ref, shared) }));
		await syncWorksheetTables(zip, sheetPath, doc, cells, shared);
		zip.file(sheetPath, buildXml(doc));
		restored = true;
	}
	return restored ? packed(zip) : undefined;
}
