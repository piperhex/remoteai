// OpenDocument Spreadsheet (.ods and flat .fods) reading and writing for the shared xlsx
// workbook model. A separate subpath (`ooxml-core/xlsx/ods`) that `xlsx/load` imports on first use,
// so the main entries carry none of it. Opening a file never downloads the writer.
export { loadFlatOds, loadOds } from './read';
export { readOdsBasicModule } from './basic-module';
import type { Workbook } from '../model';
import type { SaveOdsOptions } from './write';

export type { SaveOdsOptions } from './write';

/** Serializes `workbook` as an .ods package; the writer loads on the first save. */
export async function saveOds(
	workbook: Workbook,
	options: SaveOdsOptions = {},
): Promise<Uint8Array> {
	const { saveOds: save } = await import('./write');
	return save(workbook, options);
}

/** Serializes a flat OpenDocument spreadsheet with inline pictures and charts. */
export async function saveFlatOds(
	workbook: Workbook,
	options: SaveOdsOptions = {},
): Promise<Uint8Array> {
	const { saveOds: save } = await import('./write');
	return save(workbook, options, true);
}
export { openFormulaToExcel } from './formula-read';
export { excelToOpenFormula } from './formula-write';
export { isOdsMime, ODS_MIME } from './odf';
