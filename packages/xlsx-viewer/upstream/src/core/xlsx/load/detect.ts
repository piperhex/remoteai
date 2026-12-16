// Spreadsheet format detection, loading and saving: .xlsx/.xlsm (OPC zip), Excel Binary Workbooks
// (.xlsb), password-protected (encrypted) packages, Excel 97-2003 .xls (OLE2 compound file) and CSV
// text. Detection sniffs
// content; a file name only distinguishes macro-enabled and binary packages and never overrides
// what the bytes are.
import { PasswordRequiredError } from '../../crypto/errors';
import { decodeXmlBytes } from '../../xml/decode';
import {
	decryptOoxmlPackage,
	encryptOoxmlPackage,
	isEncryptedOoxmlPackage,
	type EncryptionOptions,
} from '../../crypto/index';
import type { Workbook } from '../model';
import type { VbaProjectModel } from '../../vba/project';
import { loadXlsx, type XlsxLoadLimits } from '../read/index';
import { resolveLoadLimits } from '../read/limits';
import { csvToWorkbook, sheetNameFromFileName, sheetToCsv } from './csv';
import type { CsvImportOptions } from './csv-import';
import { loadLegacyXls, saveLegacyXls } from './legacy-xls';
import { loadOdsWorkbook, saveOdsWorkbook } from './ods-loader';
import { loadXlsbWorkbook, saveXlsbWorkbook } from './xlsb-loader';
import type { SaveOdsOptions } from '../ods/write';
import { prepareWorkbookFormulas } from '../formula/prepare-filterxml';
import { decodeSpreadsheetText } from './text-decode';
import { withWorkbookBindings } from '../document-modules';

/**
 * A detected spreadsheet format. `'encrypted'` is an OOXML package saved with a password to open
 * (a compound file holding EncryptionInfo and EncryptedPackage, not a legacy .xls); `'xlsb'` is
 * an Excel Binary Workbook, read through the lazy `ooxml-core/xlsx/xlsb` entry; `'ods'` is an OpenDocument
 * Spreadsheet package and `'fods'` its flat XML form.
 */
export type WorkbookFormat =
	| 'xlsx'
	| 'xlsm'
	| 'xls'
	| 'csv'
	| 'encrypted'
	| 'xlsb'
	| 'ods'
	| 'fods';

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

const toBytes = (input: Uint8Array | ArrayBuffer): Uint8Array =>
	input instanceof Uint8Array ? input : new Uint8Array(input);

const startsWith = (bytes: Uint8Array, magic: readonly number[]): boolean =>
	magic.every((value, index) => bytes[index] === value);

/**
 * The lower-cased entry names of a zip, read from the uncompressed file names in the central
 * directory so detection stays synchronous (empty when the directory cannot be found).
 */
function zipEntryNames(bytes: Uint8Array): Set<string> {
	const names = new Set<string>();
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let end = -1;
	for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 65557); at--) {
		if (view.getUint32(at, true) === 0x06054b50) {
			end = at;
			break;
		}
	}
	if (end < 0) return names;
	const count = view.getUint16(end + 10, true);
	let at = view.getUint32(end + 16, true);
	const decoder = new TextDecoder();
	for (let i = 0; i < count && at + 46 <= bytes.length; i++) {
		if (view.getUint32(at, true) !== 0x02014b50) break;
		const nameLength = view.getUint16(at + 28, true);
		const extraLength = view.getUint16(at + 30, true);
		const commentLength = view.getUint16(at + 32, true);
		names.add(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength)).toLowerCase());
		at += 46 + nameLength + extraLength + commentLength;
	}
	return names;
}

/** Text when the first bytes hold no NUL characters (UTF-16 text is recognised by its BOM). */
function looksLikeText(bytes: Uint8Array): boolean {
	if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
		return true;
	const sample = bytes.subarray(0, 4096);
	return !sample.includes(0);
}

const FLAT_ODS =
	/<(?:[\w.-]+:)?document\b[^>]*\bmimetype\s*=\s*["']application\/vnd\.oasis\.opendocument\.spreadsheet/;

/** A flat OpenDocument Spreadsheet announces its type on the root element. */
function looksLikeFlatOds(bytes: Uint8Array): boolean {
	const head = bytes.subarray(0, 8192);
	// A flat document can be UTF-16, with or without a BOM. The sample may
	// end midway through a character. The full XML reader is strict.
	return FLAT_ODS.test(decodeXmlBytes(head, { fatal: false }));
}

/** Sniffs a spreadsheet's format from its bytes (and, for macro-enabled packages, its name). */
export function detectWorkbookFormat(
	input: Uint8Array | ArrayBuffer,
	fileName?: string,
): WorkbookFormat {
	const bytes = toBytes(input);
	if (startsWith(bytes, CFB_MAGIC)) return isEncryptedOoxmlPackage(bytes) ? 'encrypted' : 'xls';
	if (startsWith(bytes, ZIP_MAGIC)) {
		const names = zipEntryNames(bytes);
		if (names.has('xl/workbook.bin')) return 'xlsb';
		if (names.has('mimetype') && names.has('content.xml') && !names.has('[content_types].xml'))
			return 'ods';
		if (fileName && /\.xl[st]m$/i.test(fileName)) return 'xlsm';
		return names.has('xl/vbaproject.bin') ? 'xlsm' : 'xlsx';
	}
	if (looksLikeFlatOds(bytes)) return 'fods';
	if (looksLikeText(bytes)) return 'csv';
	throw new Error(
		'Unsupported file. Open an Excel workbook (.xlsx, .xlsm, .xltx, .xltm, .xlam, .xlsb, .xls, .xla), an OpenDocument Spreadsheet (.ods) or a CSV file.',
	);
}

/**
 * Decodes CSV bytes: a UTF-16 or UTF-8 byte-order mark is honoured; otherwise strict UTF-8,
 * falling back to Windows-1252 (Excel's default "CSV (Comma delimited)" encoding).
 */
export function decodeText(bytes: Uint8Array): string {
	return decodeSpreadsheetText(bytes);
}

export interface LoadWorkbookOptions {
	/** The file name, used for the CSV sheet name and to recognise macro-enabled packages. */
	fileName?: string;
	/** CSV field delimiter; detected when omitted. */
	delimiter?: string;
	/**
	 * The password to open an encrypted (password-protected) .xlsx/.xlsm. Without it such a file
	 * throws `PasswordRequiredError` (`code: 'password-required'`); a wrong one throws
	 * `IncorrectPasswordError` (`code: 'incorrect-password'`).
	 */
	password?: string;
	/**
	 * Import CSV fields starting with `=` as formulas, as Excel does. Off by default: a CSV from an
	 * untrusted source would otherwise inject live formulas (`=HYPERLINK(...)`).
	 */
	formulas?: boolean;
	/**
	 * Size limits for an .xlsx/.xlsm/.xltx package, also once decrypted (see `loadXlsx`). Over a
	 * limit throws `WorkbookTooLargeError` (`code: 'workbook-too-large'`, `limit` names it; test it
	 * with `isWorkbookTooLargeError`). The .xlsb and .ods readers apply them too; the .xls and CSV
	 * readers do not.
	 */
	limits?: XlsxLoadLimits;
	/**
	 * How CSV fields are typed: the automatic conversions, column formats (text, a date order,
	 * skip), number separators and trailing minus, and whether lossy conversions are reported.
	 */
	csv?: CsvImportOptions;
}

const ENCRYPTED_WARNING =
	'This workbook was opened with a password. Saving writes it without the password unless one is set again when saving.';

/** The plain package of an encrypted workbook. */
async function decryptWorkbook(bytes: Uint8Array, password: string | undefined) {
	if (password === undefined) {
		throw new PasswordRequiredError(
			'This workbook is password protected. Enter the password to open it.',
		);
	}
	const plain = await decryptOoxmlPackage(bytes, password);
	if (!startsWith(plain, ZIP_MAGIC)) {
		throw new Error('The decrypted file is not an Excel workbook package.');
	}
	return plain;
}

/**
 * Loads any supported spreadsheet: .xlsx, .xlsm, .xltx, .xltm, .xlam, .xlsb (also password-protected), .xls,
 * .ods or CSV.
 */
export async function loadWorkbook(
	input: Uint8Array | ArrayBuffer,
	options: LoadWorkbookOptions = {},
): Promise<Workbook> {
	// Checked before detection and decryption, so a bad limit fails at once, whatever the input.
	const limits = options.limits && resolveLoadLimits(options.limits);
	let bytes = toBytes(input);
	let format = detectWorkbookFormat(bytes, options.fileName);
	const encrypted = format === 'encrypted';
	if (encrypted) {
		bytes = await decryptWorkbook(bytes, options.password);
		format = detectWorkbookFormat(bytes, options.fileName);
	}
	if (format === 'xlsb') {
		const workbook = await loadXlsbWorkbook(bytes, limits);
		if (encrypted) workbook.warnings.push(ENCRYPTED_WARNING);
		await prepareWorkbookFormulas(workbook);
		return workbook;
	}
	if (format === 'ods' || format === 'fods') {
		const workbook = await loadOdsWorkbook(bytes, format === 'fods', limits);
		await prepareWorkbookFormulas(workbook);
		return workbook;
	}
	if (format === 'xls') {
		const workbook = await loadLegacyXls(bytes);
		await prepareWorkbookFormulas(workbook);
		return workbook;
	}
	if (format === 'csv') {
		const workbook = csvToWorkbook(decodeText(bytes), {
			...options.csv,
			sheetName: sheetNameFromFileName(options.fileName),
			...(options.delimiter === undefined ? {} : { delimiter: options.delimiter }),
			...(options.formulas === undefined ? {} : { formulas: options.formulas }),
		});
		if (options.formulas) await prepareWorkbookFormulas(workbook);
		return workbook;
	}
	const workbook = await loadXlsx(bytes, limits ? { limits } : {});
	if (encrypted) workbook.warnings.push(ENCRYPTED_WARNING);
	return workbook;
}

export interface SaveWorkbookOptions {
	/** Preserve the source package family unless Save As selected a different one. */
	packageKind?: NonNullable<import('../write/save').SaveXlsxOptions['packageKind']>;
	/** An edited copy of the existing unsigned project, only for an .xlsb copy. */
	xlsbProject?: VbaProjectModel;
	/** An edit of the original unsigned VBA project for an .xls or .xla copy. */
	xlsProject?: VbaProjectModel;
	/** The sheet a CSV save writes (default the active sheet). */
	sheetIndex?: number;
	/**
	 * Encrypts an `'xlsx'` save with this password to open (agile encryption, AES-256 and
	 * SHA-512, as Excel 2010 and later write). Not available for CSV.
	 */
	password?: string;
	/** Advanced encryption settings for a password save (scheme, key size, spin count). */
	encryption?: EncryptionOptions;
	/** Loss reporting for both packaged and flat OpenDocument copies. */
	ods?: SaveOdsOptions;
}

/**
 * Serializes a workbook. `'xlsx'` writes the whole workbook as an OOXML package (an .xls or CSV
 * source is converted to .xlsx; templates and add-ins keep their kind), encrypted when `password` is
 * given. `'ods'` writes a packaged OpenDocument spreadsheet and `'fods'` writes its flat XML form.
 * `'csv'` writes one sheet (`sheetIndex`, default the active sheet) as UTF-8 CSV with a
 * byte-order mark, as Excel's "CSV UTF-8" does. A number as the third argument is the
 * `sheetIndex` (the original signature). `'xls'` and `'xlsb'` retain the original
 * binary file for supported scalar edits and refuse incompatible changes.
 */
export async function saveWorkbook(
	workbook: Workbook,
	format: 'xlsx' | 'csv' | 'ods' | 'fods' | 'xls' | 'xlsb',
	sheetIndexOrOptions?: number | SaveWorkbookOptions,
): Promise<Uint8Array> {
	const options: SaveWorkbookOptions =
		typeof sheetIndexOrOptions === 'number'
			? { sheetIndex: sheetIndexOrOptions }
			: { ...sheetIndexOrOptions };
	if (options.encryption) options.encryption = { ...options.encryption };
	if (options.packageKind && format !== 'xlsx')
		throw new Error('Workbook, template and add-in package kinds require an Excel XML save.');
	if (options.xlsbProject && format !== 'xlsb')
		throw new Error('An Excel Binary Workbook project requires an .xlsb copy.');
	if (options.xlsProject && format !== 'xls')
		throw new Error('A legacy Excel project requires an .xls or .xla copy.');
	if (format === 'xlsb') {
		const project = options.xlsbProject;
		return withWorkbookBindings(
			workbook,
			async () => {
				const bytes = await saveXlsbWorkbook(workbook, project);
				return options.password === undefined
					? bytes
					: encryptOoxmlPackage(bytes, options.password, options.encryption ?? {});
			},
			project,
		);
	}
	if (format === 'xls') {
		if (options.password !== undefined || options.encryption)
			throw new Error('Save as an Excel XML workbook to add a password.');
		const project = options.xlsProject;
		return withWorkbookBindings(workbook, () => saveLegacyXls(workbook, project), project);
	}
	if (format === 'ods' || format === 'fods') {
		if (options.password !== undefined || options.encryption)
			throw new Error(`An .${format} file cannot be password protected here. Save as .xlsx.`);
		return saveOdsWorkbook(workbook, options.ods, format === 'fods');
	}
	if (format === 'xlsx') {
		// The writer loads on first save, so opening a workbook does not download it.
		return withWorkbookBindings(workbook, async () => {
			const { saveXlsx } = await import('../write/index');
			const bytes = await saveXlsx(workbook, {
				...(options.packageKind && { packageKind: options.packageKind }),
			});
			if (options.password === undefined) return bytes;
			return encryptOoxmlPackage(bytes, options.password, options.encryption ?? {});
		});
	}
	if (options.password !== undefined) {
		throw new Error('A CSV file cannot be password protected; save as .xlsx to set a password.');
	}
	const csv = sheetToCsv(workbook, options.sheetIndex ?? workbook.activeSheet);
	return new TextEncoder().encode(`﻿${csv}`);
}
