import type { Workbook } from '../model';
import type { SaveXlsxOptions } from './save';
import type { PackageWriter } from './package-writer';
import { relationshipsPartFor } from '../../opc/relationships';

/** A trusted project must survive an ordinary save even if a caller detached the source
 * package or an unrelated writer reused one of the original part names. */
export function requireCarriedProject(
	workbook: Workbook,
	writer: PackageWriter,
	linked: boolean,
): void {
	const vba = workbook.vba;
	if (!vba?.trusted) return;
	const part = vba.partName;
	if (!linked || !part || !writer.keepsOriginal(part) || !writer.source?.byteLength(part))
		throw new Error(
			'The original Excel VBA project is unavailable. Save stopped to protect the workbook.',
		);
	if (
		vba.relatedParts.length &&
		(!writer.keepsOriginal(writer.source.actual(relationshipsPartFor(part))) ||
			vba.relatedParts.some((name) => !writer.keepsOriginal(name)))
	)
		throw new Error('The Excel VBA project is missing related parts. Keep the original workbook.');
}

/** The bytes of the workbook's VBA project as loaded, if it has one. Never parsed or run here. */
export function workbookVbaProject(workbook: Workbook): Uint8Array | undefined {
	const name = workbook.vba?.partName;
	const bytes = name ? workbook.source?.parts.get(name) : undefined;
	return bytes && new Uint8Array(bytes);
}

/** Resolves the target package family separately from whether it can carry macros. */
export function xlsxPackageExtension(
	workbook: Workbook,
	macroEnabled: boolean,
	packageKind?: SaveXlsxOptions['packageKind'],
) {
	// Excel has no macro-free add-in extension, even when the project is removed.
	const addin = workbook.format === 'xlam' || (workbook.format === 'xls' && workbook.legacyAddin);
	if (packageKind === 'addin' || (packageKind === undefined && addin)) return 'xlam';
	// Empty macro-enabled workbooks are valid. Keep the container on ordinary saves,
	// without using its extension to decide whether to carry any project or XLM sheet.
	if (!workbook.vba && (workbook.format === 'xlsm' || workbook.format === 'xltm'))
		macroEnabled = true;
	if (
		packageKind === 'template' ||
		(packageKind === undefined && (workbook.format === 'xltx' || workbook.format === 'xltm'))
	)
		return macroEnabled ? 'xltm' : 'xltx';
	return macroEnabled ? 'xlsm' : 'xlsx';
}

/** The extension `saveXlsx` writes for this package family and VBA policy. */
export function xlsxSaveExtension(
	workbook: Workbook,
	options: SaveXlsxOptions = {},
): ReturnType<typeof xlsxPackageExtension> {
	const vba = workbook.vba;
	const project = options.vbaProject === undefined ? vba?.trusted === true : !!options.vbaProject;
	const extension = xlsxPackageExtension(
		workbook,
		project || (vba?.macroEnabled === true && vba.macroSheets),
		options.packageKind,
	);
	if (options.vbaProject === null && !vba?.macroSheets) {
		if (extension === 'xlsm') return 'xlsx';
		if (extension === 'xltm') return 'xltx';
	}
	return extension;
}
