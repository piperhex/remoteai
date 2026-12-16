/**
 * File commands raised by the title bar, the File backstage and shortcuts. Each is first announced
 * as a cancelable `file-command` event so hosts can take over file I/O; when no host cancels it the
 * editor runs a browser-only default (file picker, download, print).
 */
import { documentMimeType, fileCommandDetail } from 'ooxml-core/embedding';
import { xlsxSaveExtension, type SaveXlsxOptions, type Workbook } from 'ooxml-core/xlsx';
import { emit, type FileCommand } from './events';

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const ODS_TYPE = 'application/vnd.oasis.opendocument.spreadsheet';
const TYPES: Record<string, string> = {
	xlsx: XLSX_TYPE,
	xlsm: documentMimeType('.xlsm'),
	xlam: documentMimeType('.xlam'),
	xltx: documentMimeType('.xltx'),
	xltm: documentMimeType('.xltm'),
	csv: 'text/csv;charset=utf-8',
	xls: documentMimeType('.xls'),
	xla: documentMimeType('.xla'),
	xlsb: documentMimeType('.xlsb'),
	ods: ODS_TYPE,
	fods: 'application/vnd.oasis.opendocument.spreadsheet-flat-xml',
};

/** File types the Open picker accepts. */
export const OPEN_ACCEPT =
	'.xlsx,.xlsm,.xltx,.xltm,.xlam,.xlsb,.xls,.xla,.ods,.fods,.csv,.tsv,.txt';

/** Dispatches `file-command`; false when a host canceled it. */
export function announceFileCommand(
	host: HTMLElement,
	command: FileCommand,
	fileName?: string,
): boolean {
	return emit(host, 'file-command', fileCommandDetail(command, fileName));
}

export const extensionOf = (fileName: string): string =>
	/\.([^./\\]+)$/.exec(fileName)?.[1]?.toLowerCase() ?? '';

/** Keep a BIFF8 add-in's suffix on copies of the original container. A file name
 * cannot promote a converted workbook to an add-in or establish VBA bindings. */
export function binaryCopyExtension(fileName: string, workbook: Workbook | undefined) {
	if (workbook?.format === 'xlsb') return 'xlsb';
	if (workbook?.format === 'xls')
		return (workbook.legacyAddin ?? extensionOf(fileName) === 'xla') ? 'xla' : 'xls';
	return undefined;
}

/** Replaces the extension of `fileName` (or appends one). */
export function withExtension(fileName: string, extension: string): string {
	const base = fileName.trim().replace(/\.[^./\\]+$/, '') || 'Book1';
	return `${base}.${extension}`;
}

/**
 * The extension a save writes. OpenDocument spreadsheets stay .ods (a flat .fods is saved as
 * .ods). An Excel package is named by its written package kind and whether it retains macros,
 * never by the name it was opened under. Excel refuses mismatched extensions and content types.
 */
export function saveExtension(
	fileName: string,
	workbook: Workbook | undefined,
	packageKind?: SaveXlsxOptions['packageKind'],
): ReturnType<typeof xlsxSaveExtension> | 'ods' {
	const extension = extensionOf(fileName);
	if ((extension === 'ods' || extension === 'fods') && !needsExcelPackage(workbook)) return 'ods';
	return workbook ? xlsxSaveExtension(workbook, packageKind ? { packageKind } : {}) : 'xlsx';
}

/** An OpenDocument name alone must never discard an add-in or macros. */
export function needsExcelPackage(workbook: Workbook | undefined): boolean {
	return (
		workbook?.format === 'xlam' ||
		(workbook?.format === 'xls' && !!workbook.legacyAddin) ||
		// Imported Basic libraries require a separate ODS copy. They do
		// not require an Excel file, which would discard the libraries.
		(!!workbook?.requiresMacroCopy && workbook.format !== 'ods') ||
		!!workbook?.hasCustomRibbon ||
		!!workbook?.vba?.hasProject ||
		!!workbook?.vba?.macroSheets ||
		!!workbook?.vba?.suspicious
	);
}

/** A successful Save As can change the active file without changing the source package
 * used to carry original parts. A download or a copy that leaves the original open cannot. */
const activeFormats = new WeakMap<Workbook, 'xlsx' | 'ods'>();

export function rememberSaveFormat(workbook: Workbook, format: 'xlsx' | 'ods'): void {
	activeFormats.set(workbook, format);
}

export function currentExtension(fileName: string, workbook: Workbook | undefined) {
	if (!workbook) return saveExtension(fileName, undefined);
	const format = activeFormats.get(workbook) ?? workbook.format;
	if (format === 'new') return saveExtension(fileName, workbook);
	if (format === 'ods' && !needsExcelPackage(workbook)) return 'ods';
	return saveExtension('', workbook);
}

/** A converted binary file can already have an XML extension. Comparing names alone
 * would let a provider replace the original by id on the first Save. */
export function convertedSource(workbook: Workbook): boolean {
	return (
		!activeFormats.has(workbook) &&
		(workbook.format === 'xlsb' || workbook.format === 'xls' || workbook.format === 'csv')
	);
}

/** Hosts calling saveBytes('xlsx') must not replace an imported non-XML workbook
 * or an OpenDocument source with the converted Excel package. */
export function requiresConversionCopy(workbook: Workbook | undefined): boolean {
	return (
		!!workbook &&
		(convertedSource(workbook) || (activeFormats.get(workbook) ?? workbook.format) === 'ods')
	);
}

export const workbookMime = (fileName: string): string => TYPES[extensionOf(fileName)] ?? XLSX_TYPE;

export function blobFor(bytes: Uint8Array, fileName: string): Blob {
	return new Blob([new Uint8Array(bytes)], { type: workbookMime(fileName) });
}

/** Starts a browser download of `bytes` named `fileName`. */
export function downloadBytes(
	doc: Document,
	bytes: Uint8Array,
	fileName: string,
	mime?: string,
): void {
	if (typeof URL.createObjectURL !== 'function')
		throw new Error('This browser cannot start the download. The workbook is still open.');
	const url = URL.createObjectURL(
		mime ? new Blob([new Uint8Array(bytes)], { type: mime }) : blobFor(bytes, fileName),
	);
	const anchor = doc.createElement('a');
	anchor.href = url;
	anchor.download = fileName;
	anchor.style.display = 'none';
	doc.body.append(anchor);
	try {
		anchor.click();
	} finally {
		anchor.remove();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}

/** Opens the browser file picker; resolves with the chosen file's bytes and name. */
export function pickFile(
	root: ShadowRoot | HTMLElement,
	accept = OPEN_ACCEPT,
): Promise<{ bytes: Uint8Array; name: string } | undefined> {
	const doc = root.ownerDocument ?? document;
	const input = doc.createElement('input');
	input.type = 'file';
	input.accept = accept;
	input.hidden = true;
	root.append(input);
	return new Promise((resolve, reject) => {
		input.addEventListener('change', () => {
			const file = input.files?.[0];
			input.remove();
			if (!file) return resolve(undefined);
			file
				.arrayBuffer()
				.then((buffer) => resolve({ bytes: new Uint8Array(buffer), name: file.name }), reject);
		});
		input.addEventListener('cancel', () => {
			input.remove();
			resolve(undefined);
		});
		input.click();
	});
}
