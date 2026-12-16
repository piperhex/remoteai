// Reads an opened file into a workbook. A plain package (.xlsx, .xlsm, .xltx) opened without a
// password is read by the main entry (`loadXlsx`), which the editor has loaded anyway, so the format
// loader (`ooxml-core/xlsx/load`: .xls, CSV and password-protected packages, with the compound file
// and decryption code) downloads only for those. Anything the main entry cannot read, an .xlsb
// (also a zip) for one, goes to the format loader, which reads it (the .xlsb reader is a further
// lazy chunk) or says why it cannot.
import { loadXlsx, type Workbook, type XlsxLoadLimits } from 'ooxml-core/xlsx';
import type { CsvImportOptions } from 'ooxml-core/xlsx/load';

export interface WorkbookReadOptions {
	fileName?: string;
	password?: string;
	limits?: XlsxLoadLimits;
	csv?: CsvImportOptions;
}

const lowerName = (name: string) => name.replace(/^\//, '').toLowerCase();

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

/** Whether `bytes` start as a zip archive (an OPC package). */
export const isZipPackage = (bytes: Uint8Array): boolean =>
	ZIP_MAGIC.every((value, index) => bytes[index] === value);

/** The options of `loadWorkbook` (and the open worker's request) that `options` sets. */
export const loadOptions = (options: WorkbookReadOptions) => ({
	...(options.fileName === undefined ? {} : { fileName: options.fileName }),
	...(options.password === undefined ? {} : { password: options.password }),
	...(options.limits === undefined ? {} : { limits: options.limits }),
	...(options.csv === undefined ? {} : { csv: options.csv }),
});

/** Reads any supported spreadsheet file, as `loadWorkbook` of `ooxml-core/xlsx/load` does. */
export async function readWorkbook(
	input: Uint8Array | ArrayBuffer,
	options: WorkbookReadOptions = {},
): Promise<Workbook> {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (options.password === undefined && isZipPackage(bytes)) {
		let workbook: Workbook | undefined;
		try {
			workbook = await loadXlsx(bytes, options.limits ? { limits: options.limits } : {});
		} catch {
			// Read again below, where the format loader reports what is wrong with the file.
		}
		const parts = new Set([...(workbook?.source?.parts.keys() ?? [])].map(lowerName));
		// An Excel Binary Workbook goes on to the format loader, which reads it.
		if (workbook && !parts.has('xl/workbook.bin')) return workbook;
	}
	const { loadWorkbook } = await import('ooxml-core/xlsx/load');
	return loadWorkbook(bytes, loadOptions(options));
}
