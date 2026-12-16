// Spreadsheet loading for every supported input: .xlsx/.xlsm (OPC zip), .xlsb, .ods, password-protected
// (encrypted) packages through the shared crypto area, Excel 97-2003 .xls and CSV. The legacy
// reader and the encrypted-package container inline the shared `@christophervr/ole2` codecs at
// build time (see tsup.config.ts); the main `xlsx` entry never imports ole2.
export {
	decodeText,
	detectWorkbookFormat,
	loadWorkbook,
	saveWorkbook,
	type LoadWorkbookOptions,
	type SaveWorkbookOptions,
	type WorkbookFormat,
} from './detect';
export {
	DataIntegrityError,
	IncorrectPasswordError,
	PasswordRequiredError,
	UnsupportedWorkbookError,
	WorkbookTooLargeError,
	isOoxmlCryptoError,
	isWorkbookTooLargeError,
	type OoxmlCryptoErrorCode,
	type UnsupportedWorkbookErrorCode,
	type XlsbErrorCode,
} from './errors';
export { isEncryptedOoxmlPackage, type EncryptionOptions } from '../../crypto/index';
export {
	LegacyXlsError,
	loadLegacyXls,
	saveLegacyXls,
	type LegacyXlsErrorCode,
} from './legacy-xls';
export {
	csvToWorkbook,
	detectDelimiter,
	parseCsv,
	sheetNameFromFileName,
	neutraliseCsvFormula,
	sheetToCsv,
	type CsvOptions,
	type CsvWorkbookOptions,
	type CsvWriteOptions,
} from './csv';
export type { CsvColumnFormat, CsvConversions, CsvImportOptions } from './csv-import';
export type { CsvDateOrder } from './csv-dates';
export { decodeSpreadsheetText } from './text-decode';
// Data > Edit Links and Get Data read other files, so they load with the file readers.
export {
	collectLinkRequests,
	cacheFromWorkbook,
	readLinkedValues,
	type SheetRequest,
} from '../links/external-cache';
export {
	GET_DATA_MAX_CELLS,
	GET_DATA_MAX_COLUMNS,
	GET_DATA_MAX_ROWS,
	GetDataError,
	importAsTable,
	type GetDataResult,
} from '../links/get-data';
