// `loadWorkbook` and `saveWorkbook` call the OpenDocument Spreadsheet reader and writer through
// the `ooxml-core/xlsx/ods` entry, loaded on first use and external to this bundle, so opening or
// saving an .xlsx never downloads it (see `xlsx/ods/index.ts`).
import type { Workbook } from '../model';
import { prepareXlsxChartEngine } from '../chart-engine';
import type { XlsxLoadLimits } from '../read/limits';
import type { SaveOdsOptions } from '../ods/write';

/** Reads an .ods package, or a flat .fods document. */
export async function loadOdsWorkbook(
	bytes: Uint8Array,
	flat: boolean,
	limits?: XlsxLoadLimits,
): Promise<Workbook> {
	const ods = await import('ooxml-core/xlsx/ods');
	if (!flat) return ods.loadOds(bytes, limits);
	const workbook = ods.loadFlatOds(bytes, limits);
	await prepareXlsxChartEngine(workbook);
	return workbook;
}

/** Serializes an OpenDocument spreadsheet as a ZIP package or flat XML. */
export async function saveOdsWorkbook(
	workbook: Workbook,
	options?: SaveOdsOptions,
	flat = false,
): Promise<Uint8Array> {
	const ods = await import('ooxml-core/xlsx/ods');
	return flat ? ods.saveFlatOds(workbook, options) : ods.saveOds(workbook, options);
}
