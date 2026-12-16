import type JSZip from 'jszip';
// Deep imports: the OPC barrel would bring the document properties into the chunks that the
// links entry shares with the loader.
import { ZipLimitError, openZip } from '../../opc/zip-limits';
import {
	indexZipArchive,
	inflateZipEntry,
	type ZipArchiveEntry,
	type ZipArchiveIndex,
} from '../../opc/zip-archive';
import { DeferredPartMap, defersEntry } from './deferred-parts';
import {
	type XlsxLoadLimits,
	isWorkbookTooLargeError,
	resolveLoadLimits,
	zipLimitsFor,
} from './limits';

export { SourceIndex } from './source-index';

/** Content types of the SpreadsheetML parts the reader and writer know. */
export const CONTENT_TYPES = {
	workbook: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
	workbookMacro: 'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
	template: 'application/vnd.openxmlformats-officedocument.spreadsheetml.template.main+xml',
	templateMacro: 'application/vnd.ms-excel.template.macroEnabled.main+xml',
	addin: 'application/vnd.ms-excel.addin.macroEnabled.main+xml',
	worksheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
	chartsheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.chartsheet+xml',
	sharedStrings: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml',
	styles: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml',
	theme: 'application/vnd.openxmlformats-officedocument.theme+xml',
	comments: 'application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml',
	threadedComments: 'application/vnd.ms-excel.threadedcomments+xml',
	persons: 'application/vnd.ms-excel.person+xml',
	table: 'application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml',
	drawing: 'application/vnd.openxmlformats-officedocument.drawing+xml',
	chart: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
	vml: 'application/vnd.openxmlformats-officedocument.vmlDrawing',
	core: 'application/vnd.openxmlformats-package.core-properties+xml',
	app: 'application/vnd.openxmlformats-officedocument.extended-properties+xml',
	rels: 'application/vnd.openxmlformats-package.relationships+xml',
	xml: 'application/xml',
	printerSettings: 'application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings',
	sheetMetadata: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheetMetadata+xml',
} as const;

/**
 * Opens a package under the input-size limit and guards it, so that every entry inflates under
 * the part-count, part-size and total limits (see {@link readZipParts}).
 */
export async function openPackage(
	input: Uint8Array | ArrayBuffer,
	limits: Required<XlsxLoadLimits>,
): Promise<JSZip> {
	return openZip(input, {
		...zipLimitsFor(limits),
		createOpenError: (cause) =>
			new Error(
				`Not a valid XLSX package: ${cause instanceof Error ? cause.message : String(cause)}`,
				{ cause },
			),
	});
}

export interface ZipPackageData {
	parts: Map<string, Uint8Array>;
	archive?: ZipArchiveIndex;
}

/**
 * Unzips a package into raw parts and (when supported) retains its {@link ZipArchiveIndex} so
 * `saveXlsx` can pass unchanged carried entries through without re-inflating/re-deflating them.
 * Falls back cleanly to JSZip for ZIP64, multidisk, or unsupported archives.
 */
export async function readZipPackage(
	input: Uint8Array | ArrayBuffer,
	limits: XlsxLoadLimits = {},
): Promise<ZipPackageData> {
	const resolved = resolveLoadLimits(limits);
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	const zipOpts = {
		...zipLimitsFor(resolved),
		createOpenError: (cause: unknown) =>
			new Error(
				`Not a valid XLSX package: ${cause instanceof Error ? cause.message : String(cause)}`,
				{ cause },
			),
	};
	const archive = indexZipArchive(bytes, zipOpts);
	if (archive) {
		const parts = new DeferredPartMap();
		const entries = new Map<string, ZipArchiveEntry>();
		let alreadyRead = 0;
		for (let i = 0; i < archive.order.length; i++) {
			const name = archive.order[i]!;
			const entry = archive.entries.get(name);
			if (!entry) continue;
			// The saved workbook can outlive the caller's input buffer.
			const ownedEntry = {
				...entry,
				nameBytes: new Uint8Array(entry.nameBytes),
				compressedData: new Uint8Array(entry.compressedData),
			};
			entries.set(name, ownedEntry);
			if (entry.directory) continue;
			const inflate = (before: number) => {
				try {
					return inflateZipEntry(ownedEntry, { limits: zipOpts, alreadyRead: before });
				} catch (error) {
					if (error instanceof ZipLimitError || isWorkbookTooLargeError(error)) throw error;
					throw zipOpts.createOpenError(error);
				}
			};
			const partName = name.replace(/^\//, '');
			if (defersEntry(partName, entry.uncompressedSize)) {
				const before = alreadyRead;
				parts.defer(partName, entry.uncompressedSize, () => inflate(before));
				alreadyRead += entry.uncompressedSize;
				continue;
			}
			const inflated = inflate(alreadyRead);
			alreadyRead += inflated.byteLength;
			parts.set(partName, inflated);
		}
		return { parts, archive: { ...archive, entries } };
	}
	const zip = await openPackage(input, resolved);
	const parts = new Map<string, Uint8Array>();
	for (const entry of Object.values(zip.files)) {
		if (entry.dir) continue;
		parts.set(entry.name.replace(/^\//, ''), await entry.async('uint8array'));
	}
	return { parts };
}

/**
 * Unzips a package into raw parts, enforcing the size and part-count limits (see
 * {@link XlsxLoadLimits}). Declared sizes give a cheap early reject; the real guard
 * (`opc/zip-limits`) counts inflated bytes while streaming each entry.
 */
export async function readZipParts(
	input: Uint8Array | ArrayBuffer,
	limits: XlsxLoadLimits = {},
): Promise<Map<string, Uint8Array>> {
	return (await readZipPackage(input, limits)).parts;
}
