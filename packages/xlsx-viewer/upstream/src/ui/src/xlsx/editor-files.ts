/**
 * Workbook I/O for the element: load (xlsx, xlsm, xlsb, xls, csv through the core's `loadWorkbook`),
 * new, save, download, and the default handlers of the File commands.
 */
import {
	documentSaveMeta,
	documentSaveReason,
	saveToStorageResult,
	type CloudOpenedFile,
	type DocumentSaveReason,
} from 'ooxml-core/embedding';
import {
	addedWorksheetModules,
	createWorkbook,
	hasDetachedVbaEdits,
	requiresMacroCopy,
	worksheetBindingKey,
	saveXlsx,
	type SaveXlsxOptions,
	type Workbook,
} from 'ooxml-core/xlsx';
import type { SaveWorkbookOptions } from 'ooxml-core/xlsx/load';
import { contentNotes, createTemplateWorkbook, formatNotes, type TemplateId } from './backstage';
import type { EditorCore } from './editor-core';
import type { RecoveryEntry } from '../files/recovery-store';
import { DEFAULT_FILE_NAME } from './editor-attributes';
import { emit, type FileCommand } from './events';
import {
	announceFileCommand,
	binaryCopyExtension,
	blobFor,
	convertedSource,
	currentExtension,
	downloadBytes,
	extensionOf,
	needsExcelPackage,
	pickFile,
	rememberSaveFormat,
	requiresConversionCopy,
	saveExtension,
	withExtension,
	workbookMime,
} from './file-commands';
import { sheetBaseName } from 'ooxml-core/xlsx/ui';
import { confirmDialog } from '../dialog/message-dialogs';
import { printWorkbook } from './print';
import { packagePassword } from './dialogs/package-password';
import type { SaveState } from './title-bar';
import { createWorkbookOpener, type WorkbookOpener } from './workbook-opener';
import { saveProgressLabel } from '../files/save-progress-label';
import { hostFontsSettled } from '../fonts/font-set-events';
import { prepareChartPainter } from './grid/chart-painter';
import { csvImportOptions } from './csv-preferences';

/** Chrome callbacks the file actions report to (title bar save state, backstage). */
export interface FileChrome {
	setSaveState(state: SaveState, detail?: string): void;
	fileNameChanged(): void;
}

const toError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)));

let sharedOpener: WorkbookOpener | undefined;
/** One opener for every editor on the page, so they share its worker. */
const sharedWorkbookOpener = (): WorkbookOpener => (sharedOpener ??= createWorkbookOpener());
const openWorkbook: WorkbookOpener = (bytes, options) => sharedWorkbookOpener()(bytes, options);

export function reportError(core: EditorCore, cause: unknown): Error {
	const error = toError(cause);
	emit(core.host, 'workbook-error', { error, message: error.message });
	core.shell?.toast(error.message, 'error');
	return error;
}

/**
 * Shows a new workbook model: fresh session, clean state, `workbook-change`. A workbook opened
 * from a file has had its calculation on open already (`calculate` false).
 */
export function showWorkbook(
	core: EditorCore,
	workbook: Workbook,
	fileName: string,
	chrome?: FileChrome,
	calculate = true,
	openedEncrypted = false,
): boolean {
	const calculationStopped = core.setWorkbook(workbook, { calculate });
	core.openedEncrypted = openedEncrypted;
	core.fileName = fileName;
	chrome?.fileNameChanged();
	chrome?.setSaveState('saved');
	emit(core.host, 'workbook-change', { workbook });
	return calculationStopped;
}

export async function loadInto(
	core: EditorCore,
	bytes: Uint8Array | ArrayBuffer,
	fileName: string | undefined,
	chrome?: FileChrome,
	cloud?: CloudOpenedFile,
	restored?: RecoveryEntry,
): Promise<void> {
	const restoring = !!restored;
	const generation = ++core.loadGeneration;
	const limits = core.limits && { ...core.limits };
	const protectOriginal =
		restoring &&
		(requiresExcelSave(core) ||
			requiresSignatureCopy(core) ||
			requiresMacroCopy(core.workbook) ||
			requiresConversionCopy(core.workbook));
	let recoveryAllowed = false;
	const csv = csvImportOptions();
	core.loading = true;
	core.requestRender();
	try {
		// The file's fonts start downloading while it parses.
		core.webfonts.prefetch(bytes);
		let password: string | undefined;
		let workbook: Workbook;
		let calculationStopped = false;
		// Host callbacks live on the page. Wait until the opened workbook is ready to show.
		const deferCalculation = core.imageProvider !== undefined;
		for (;;) {
			try {
				({ workbook, calculationStopped } = await openWorkbook(bytes, {
					deferCalculation,
					csv,
					...(limits === undefined ? {} : { limits }),
					...(fileName ? { fileName } : {}),
					...(password === undefined ? {} : { password }),
				}));
				break;
			} catch (error) {
				if (generation !== core.loadGeneration) return;
				// Password errors come from the format loader, which only such a file loads.
				const { isOoxmlCryptoError } = await import('ooxml-core/xlsx/load');
				if (!isOoxmlCryptoError(error) || error.code === 'data-integrity' || !core.host.isConnected)
					throw error;
				if (error.code === 'incorrect-password')
					core.ctx.toast(core.ctx.t(error.message), 'warning');
				password = await packagePassword(core.ctx);
				if (password === undefined || generation !== core.loadGeneration) return;
			}
		}
		if (generation !== core.loadGeneration) return;
		// The webfont fallback (`googleFonts`, off by default, bounded) and the host's `fonts` wait
		// here, so the workbook is first measured and shown with its faces; `loading` stays true.
		// The chart painter loads alongside, so the charts of the workbook are drawn as it shows.
		await Promise.all([
			core.webfonts.prepare(workbook),
			hostFontsSettled(core.hostFonts),
			prepareChartPainter(workbook),
		]);
		if (generation !== core.loadGeneration) return;
		const stoppedOnPage = showWorkbook(
			core,
			workbook,
			fileName || core.fileName || DEFAULT_FILE_NAME,
			chrome,
			deferCalculation,
			password !== undefined,
		);
		if (
			workbook.format === 'ods' &&
			workbook.hasBasicCatalog &&
			!workbook.vba &&
			core.workbook === workbook
		) {
			// The caller can reuse its buffer once load returns. Bind the picker
			// only to this file's snapshot, never to a later active workbook.
			const snapshot = Uint8Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
			core.vba.document({ basic: 'spreadsheet', bytes: () => snapshot });
		}
		if (calculationStopped || stoppedOnPage)
			core.shell?.toast(
				core.ctx.t(
					'Formulas were not all recalculated on open because it took too long or needed too much memory. Some values shown are the saved ones; press F9 to recalculate.',
				),
				'warning',
			);
		if (cloud) {
			// Set after showing: showing a workbook drops the previous file's storage and lock.
			core.fileStorage = cloud.storage;
			if (!cloud.canEdit) {
				core.setFileReadOnly(true);
				core.shell?.toast(
					core.ctx.t('This workbook is read-only because the file cannot be edited.'),
					'info',
				);
			}
		}
		if (workbook.warnings.length)
			emit(core.host, 'workbook-warning', { warnings: [...workbook.warnings] });
		const notes = [...formatNotes(workbook, core.ctx.t), ...contentNotes(workbook, core.ctx.t)];
		if (notes[0]) core.shell?.toast(notes[0], 'info');
		recoveryAllowed = password === undefined;
		if (restoring) {
			core.dirty.set(true);
			chrome?.setSaveState('dirty');
		}
	} catch (cause) {
		if (generation !== core.loadGeneration) return;
		throw reportError(core, cause);
	} finally {
		if (generation === core.loadGeneration) {
			core.loading = false;
			core.requestRender();
			// canRecover excludes an open in progress. Offer only after the successful load,
			// and never create an unencrypted recovery copy of an encrypted original.
			if (fileName && recoveryAllowed)
				core.recovery?.opened(
					{
						name: fileName,
						original: bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes),
						protectOriginal: protectOriginal || (restoring && requiresExcelSave(core)),
						restore: (snapshot, entry) => loadInto(core, snapshot, fileName, chrome, cloud, entry),
					},
					restored,
				);
		}
	}
}

/** Ask, in an in-app dialog, whether unsaved changes may be discarded. */
function confirmDiscard(core: EditorCore, message: string): Promise<boolean> {
	const t = core.ctx.t;
	return confirmDialog({
		title: t('Unsaved changes'),
		message: t(message),
		confirmLabel: t('Discard'),
		cancelLabel: t('Cancel'),
		tone: 'danger',
		host: core.host,
	});
}

/**
 * Opens a file the user picked in a cloud place: the usual discard confirmation, then the normal
 * load path. The workbook keeps `file.storage` for Save and Save As until another one is shown,
 * and is read-only when the file is (the host's own read-only switch still applies on top).
 */
export async function openCloudFile(
	core: EditorCore,
	file: CloudOpenedFile,
	chrome?: FileChrome,
	confirmed?: () => void,
): Promise<boolean> {
	if (
		core.dirty.dirty &&
		!(await confirmDiscard(core, 'Discard unsaved changes and open another workbook?'))
	)
		return false;
	confirmed?.();
	await loadInto(core, file.bytes, file.fileName, chrome, file);
	return core.fileStorage === file.storage;
}

export function newInto(core: EditorCore, chrome?: FileChrome): void {
	core.loadGeneration++;
	const first = `${sheetBaseName(core.ctx.t)}1`;
	showWorkbook(core, createWorkbook({ sheets: [first] }), DEFAULT_FILE_NAME, chrome);
}

export function templateInto(core: EditorCore, id: TemplateId, chrome?: FileChrome): void {
	core.loadGeneration++;
	const workbook = createTemplateWorkbook(id, core.ctx.t);
	showWorkbook(
		core,
		workbook,
		withExtension(
			core.ctx.t(id === 'todo' ? 'To-do list' : id === 'budget' ? 'Monthly budget' : 'Invoice'),
			'xlsx',
		),
		chrome,
	);
}

function commitDraft(core: EditorCore): Workbook {
	const workbook = core.workbook;
	if (!workbook) throw new Error('No workbook is open');
	const grid = core.ctx.grid();
	if (grid?.isEditing() && !grid.commitEdit())
		throw new Error(core.ctx.t('Finish or cancel the current cell edit before saving.'));
	if (core.workbook !== workbook) throw new Error('The workbook changed during save.');
	return workbook;
}

export async function saveBytes(
	core: EditorCore,
	format: 'xlsx' | 'csv' | 'ods' = 'xlsx',
	packageKind?: SaveXlsxOptions['packageKind'],
	onOdsLoss?: (messages: string[]) => void,
): Promise<Uint8Array> {
	return serializeWorkbook(core, commitDraft(core), format, packageKind, onOdsLoss);
}

/** Sheet XML and the VBA storage must describe the same workbook, even for recovery
 * snapshots and when the user changes the sheet list during the async package write. */
export async function excelPackage(
	core: EditorCore,
	workbook: Workbook,
	packageKind?: SaveXlsxOptions['packageKind'],
	recovery = false,
): Promise<Uint8Array> {
	const before = worksheetBindingKey(workbook);
	const requireCurrent = core.vba.saveCheckpoint();
	if (hasDetachedVbaEdits(workbook))
		throw new Error(
			core.ctx.t(
				'Restore the removed sheets with Undo or recover their VBA under File > Info before saving.',
			),
		);
	// Only a live editor knows the user's pending VBA edits. Otherwise the
	// package writer can generate new sheet modules from the loaded project.
	const live = core.vba.hasProjectChanges;
	const prepare = !live && addedWorksheetModules(workbook).length > 0;
	const bytes = await saveXlsx(workbook, {
		...(packageKind && { packageKind }),
		...(!prepare && { saveVba: (input: Promise<Uint8Array>) => core.vba.save(input, recovery) }),
	});
	requireCurrent();
	if (
		core.workbook !== workbook ||
		before !== worksheetBindingKey(workbook) ||
		hasDetachedVbaEdits(workbook)
	)
		throw new Error('The workbook changed during save.');
	return bytes;
}

const outputExtensions = new WeakMap<Uint8Array, string>();

async function serializeWorkbook(
	core: EditorCore,
	workbook: Workbook,
	format: 'xlsx' | 'csv' | 'ods' | 'fods',
	packageKind?: SaveXlsxOptions['packageKind'],
	onOdsLoss?: (messages: string[]) => void,
	basicModules?: NonNullable<SaveWorkbookOptions['ods']>['basicModules'],
): Promise<Uint8Array> {
	// A plain package is written by the main entry; the format loader (CSV, password) loads on use.
	if (format === 'xlsx') {
		const password = core.savePassword;
		const bytes = await excelPackage(core, workbook, packageKind);
		const extension = core.vba.extensionOf(bytes) ?? saveExtension('', workbook, packageKind);
		let output = bytes;
		if (password !== undefined) {
			const bindings = worksheetBindingKey(workbook);
			const requireCurrent = core.vba.saveCheckpoint();
			const { encryptOoxmlPackage } = await import('ooxml-core/crypto');
			output = await encryptOoxmlPackage(bytes, password);
			requireCurrent();
			if (bindings !== worksheetBindingKey(workbook) || hasDetachedVbaEdits(workbook))
				throw new Error('The worksheet bindings changed while encrypting the workbook.');
		}
		if (core.workbook !== workbook || password !== core.savePassword)
			throw new Error('The workbook changed during save.');
		outputExtensions.set(output, extension);
		return output;
	}
	const sheetIndex = core.activeSheet;
	const { saveWorkbook } = await import('ooxml-core/xlsx/load');
	return saveWorkbook(workbook, format, {
		sheetIndex,
		...(format === 'ods' || format === 'fods'
			? {
					ods: {
						...(basicModules && { basicModules }),
						onLoss:
							onOdsLoss ??
							(() =>
								core.shell?.toast(
									core.ctx.t('Some workbook features could not be preserved in the .ods copy.'),
									'info',
								)),
					},
				}
			: {}),
	});
}

/** The format a workbook named `fileName` is saved in: .ods stays OpenDocument, the rest is .xlsx. */
export const saveFormat = (fileName: string): 'xlsx' | 'ods' =>
	saveExtension(fileName, undefined) === 'ods' ? 'ods' : 'xlsx';

export function requiresExcelSave(core: EditorCore): boolean {
	return (
		needsExcelPackage(core.workbook) ||
		core.vba.hasProjectChanges ||
		core.savePassword !== undefined ||
		core.openedEncrypted
	);
}

export { requiresMacroCopy };

/** A regenerated workbook loses its package signatures. An untouched VBA signature
 * survives a workbook edit and needs a copy only if the project itself changed. */
export function requiresSignatureCopy(core: EditorCore): boolean {
	return !!core.workbook?.signatures || core.vba.removesSignature;
}

function signatureCopyNotice(core: EditorCore): string {
	return core.ctx.t('Saving these changes will remove digital signatures from the copy.');
}

export function currentSaveFormat(core: EditorCore): 'xlsx' | 'ods' {
	return !requiresExcelSave(core) && currentExtension(core.fileName, core.workbook) === 'ods'
		? 'ods'
		: 'xlsx';
}

export async function saveBlob(core: EditorCore): Promise<Blob> {
	const workbook = core.workbook;
	const fileName = core.fileName;
	const format = currentSaveFormat(core);
	const bytes = await saveBytes(core, format);
	if (core.workbook !== workbook) throw new Error('The workbook changed during save.');
	return blobFor(
		bytes,
		withExtension(fileName, outputExtensions.get(bytes) ?? savedExtension(core, format)),
	);
}

export const savedExtension = (
	core: EditorCore,
	format: 'xlsx' | 'ods',
	packageKind?: SaveXlsxOptions['packageKind'],
): string =>
	format === 'ods'
		? 'ods'
		: (core.vba.savedExtension ?? saveExtension('', core.workbook, packageKind));

function saveAsPackageKind(fileName: string): SaveXlsxOptions['packageKind'] {
	const extension = extensionOf(fileName);
	if (extension === 'xlam') return 'addin';
	if (extension === 'xltx' || extension === 'xltm') return 'template';
	if (extension === 'xlsx' || extension === 'xlsm') return 'workbook';
	return undefined;
}

/** Editors with a save pending; a Save or Save As meanwhile is ignored, not queued. */
const saving = new WeakSet<EditorCore>();

/** True while `core` has a save pending. */
export const isSaving = (core: EditorCore): boolean => saving.has(core);

function confirmCopy(core: EditorCore, message: string) {
	const t = core.ctx.t;
	return confirmDialog({
		title: t('Save As'),
		message,
		confirmLabel: t('Save'),
		cancelLabel: t('Cancel'),
		tone: 'danger',
		host: core.host,
	});
}

function plainCopyNotice(core: EditorCore): string {
	return core.ctx.t(
		'This copy will have no password. Anyone with the copy can open it. Set a password under File > Info to save an encrypted Excel workbook.',
	);
}

type OutputFormat = 'xlsx' | 'ods' | 'csv';

/** Re-evaluate after asynchronous writes. Approval to lose one feature does not cover
 * a signature, password or VBA edit that appeared while the package was being written. */
function copyWarnings(core: EditorCore, format: OutputFormat): string[] {
	const warnings: string[] = [];
	const t = core.ctx.t;
	if (core.recovery?.requiresCopy)
		warnings.push(t('Save the recovered workbook separately to keep the original file.'));
	const plain =
		format === 'xlsx'
			? core.openedEncrypted && core.savePassword === undefined
			: core.openedEncrypted || core.savePassword !== undefined;
	if (plain) warnings.push(plainCopyNotice(core));
	if (requiresSignatureCopy(core)) warnings.push(signatureCopyNotice(core));
	if (format === 'xlsx') {
		if (requiresMacroCopy(core.workbook))
			warnings.push(t('Some macro content cannot be saved safely. Keep the original file.'));
	} else if (
		needsExcelPackage(core.workbook) ||
		core.vba.hasProjectChanges ||
		(format === 'csv' && core.workbook?.requiresMacroCopy)
	) {
		warnings.push(
			format === 'ods'
				? t(
						'An .ods copy cannot keep Excel add-ins or macros. Save a copy and keep the original open?',
					)
				: t(
						'A CSV copy keeps only the current sheet’s values. It cannot keep Excel add-ins or macros.',
					),
		);
	}
	return warnings;
}

function copyPrompt(core: EditorCore, warnings: string[], format: OutputFormat): string {
	const includesQuestion =
		format === 'ods' && (needsExcelPackage(core.workbook) || core.vba.hasProjectChanges);
	return includesQuestion
		? warnings.join('\n\n')
		: [...warnings, core.ctx.t('Save a separate copy and keep the original open?')].join('\n\n');
}

function checkCopyWarnings(core: EditorCore, format: OutputFormat, approved: string[]): void {
	for (const warning of copyWarnings(core, format))
		if (!approved.includes(warning)) throw new Error(warning);
}

async function exportFile(core: EditorCore, requested: string | undefined, format: 'xlsx' | 'csv') {
	if (isSaving(core)) return;
	const workbook = core.workbook;
	const warnings = copyWarnings(core, format);
	saving.add(core);
	try {
		if (warnings.length && !(await confirmCopy(core, copyPrompt(core, warnings, format)))) return;
		if (core.workbook !== workbook) return;
		const bytes = await saveBytes(core, format);
		if (core.workbook !== workbook) return;
		checkCopyWarnings(core, format, warnings);
		const extension =
			format === 'csv' ? 'csv' : (outputExtensions.get(bytes) ?? savedExtension(core, 'xlsx'));
		let name = withExtension(requested ?? core.fileName, extension);
		if (
			(warnings.length || (workbook && convertedSource(workbook))) &&
			name.toLowerCase() === core.fileName.toLowerCase()
		)
			name = core.ctx.t('Copy of {name}', { name });
		downloadBytes(core.host.ownerDocument, bytes, name);
		if (format === 'csv' && (workbook?.sheets.length ?? 0) > 1)
			core.shell?.toast(core.ctx.t('Only the current sheet was saved as CSV.'), 'info');
	} finally {
		saving.delete(core);
	}
}

/** A BIFF copy is never a replacement or an acknowledgement of the converted session. */
async function downloadBinaryCopy(core: EditorCore, requested: string): Promise<void> {
	const book = core.workbook;
	const format = book?.format;
	if (!book || (format !== 'xls' && format !== 'xlsb')) return;
	const extension = binaryCopyExtension(core.fileName, book);
	if (!extension || extensionOf(requested) !== extension) return;
	const password = core.savePassword;
	const edit =
		(format === 'xlsb' || book.legacyVbaCopy) && core.vba.hasProjectChanges
			? core.vba.binaryProjectEdit('excel')
			: undefined;
	let changed = false;
	const onChange = () => (changed = true);
	const available = () =>
		!changed &&
		book.format === format &&
		core.workbook === book &&
		binaryCopyExtension(core.fileName, book) === extension &&
		(edit
			? edit.current() && book.vba?.trusted && !hasDetachedVbaEdits(book)
			: !core.vba.hasProjectChanges) &&
		core.savePassword === password &&
		(format === 'xlsb'
			? !core.openedEncrypted || password !== undefined
			: !core.openedEncrypted && password === undefined);
	const refused = () =>
		new Error(
			core.ctx.t(
				'These edits cannot be saved in the original {format} format. Save a converted copy and keep the original file.',
				{ format: `.${extension}` },
			),
		);
	if (!available()) throw refused();
	saving.add(core);
	try {
		const question =
			format === 'xls'
				? core.ctx.t(
						edit
							? 'Save an {format} copy with the edited VBA project and supported cell values? Changed text loses rich formatting. Recalculate formulas in Excel.'
							: 'Save an {format} copy with the original macros and supported cell values? Changed text loses rich formatting. Recalculate formulas in Excel.',
						{ format: `.${extension}` },
					)
				: edit
					? core.ctx.t(
							'Save an .xlsb copy with the edited VBA project and supported edits to cells and workbook settings? Recalculate formulas in Excel.',
						)
					: core.ctx.t(
							'Save an .xlsb copy with the original macros and supported edits to cells and workbook settings? Recalculate formulas in Excel.',
						);
		if (!(await confirmCopy(core, question))) return;
		if (!available() || commitDraft(core) !== book || !available()) return;
		core.host.addEventListener('workbook-change', onChange);
		const { saveWorkbook } = await import('ooxml-core/xlsx/load');
		if (!available()) throw refused();
		const bytes = await saveWorkbook(book, format, {
			...(password !== undefined && { password }),
			...(edit &&
				(format === 'xls' ? { xlsProject: edit.project } : { xlsbProject: edit.project })),
		}).catch(() => {
			throw refused();
		});
		if (!available()) throw refused();
		let name = withExtension(requested, extension);
		if (name.toLowerCase() === core.fileName.toLowerCase())
			name = core.ctx.t('Copy of {name}', { name });
		downloadBytes(core.host.ownerDocument, bytes, name);
	} finally {
		core.host.removeEventListener('workbook-change', onChange);
		saving.delete(core);
	}
}

/** The public download method bypasses host storage but observes the same loss policy. */
export function downloadWorkbook(core: EditorCore, chrome?: FileChrome, name?: string) {
	return saveDownload(core, chrome, name ? 'saveAs' : 'save', name, true);
}

/**
 * Saves to the host's storage when there is one, else to a download named after the workbook;
 * .xls and .csv sources become .xlsx (Excel's notice). An edit made while the save runs keeps the
 * workbook dirty: the saved bytes do not contain it.
 */
async function saveDownload(
	core: EditorCore,
	chrome?: FileChrome,
	reason: DocumentSaveReason = 'save',
	requestedName = core.fileName,
	directDownload = false,
): Promise<void> {
	if (isSaving(core)) return;
	if (
		reason === 'saveAs' &&
		extensionOf(requestedName) === binaryCopyExtension(core.fileName, core.workbook)
	)
		return downloadBinaryCopy(core, requestedName);
	let acknowledge: ((name: string) => void) | undefined;
	const workbook = core.workbook;
	const source = workbook?.format;
	const packageKind =
		!directDownload && reason === 'saveAs' ? saveAsPackageKind(requestedName) : undefined;
	const format = reason === 'saveAs' ? saveFormat(requestedName) : currentSaveFormat(core);
	const flat = reason === 'saveAs' && format === 'ods' && extensionOf(requestedName) === 'fods';
	const copyMessage = (text: string) => (flat ? text.replaceAll('.ods', '.fods') : text);
	const warnings = copyWarnings(core, format);
	let copyOnly = warnings.length > 0;
	let name = requestedName;
	// A host that removed Save (`save: false`) never gets `storage.save`: Save As then downloads.
	const storage =
		directDownload || core.customization.commands.has('file.save')
			? undefined
			: (core.fileStorage ?? core.storage);
	let edited = false;
	const changed = () => (edited = true);
	let finishSave: ((success: boolean) => Promise<void>) | undefined;
	let persisted = false;
	saving.add(core);
	try {
		if (copyOnly) {
			const confirmed = await confirmCopy(core, copyMessage(copyPrompt(core, warnings, format)));
			if (!confirmed || core.workbook !== workbook) return;
		}
		// Save and programmatic downloads never include Basic. The Save As
		// picker explicitly confirms a separate copy, including any losses.
		const basicCopy =
			!directDownload &&
			reason === 'saveAs' &&
			format === 'ods' &&
			!flat &&
			source === 'ods' &&
			workbook?.hasBasicCatalog
				? await core.vba.chooseBasicCopy()
				: undefined;
		if (basicCopy === false || core.workbook !== workbook) return;
		if (basicCopy) {
			copyOnly = true;
			checkCopyWarnings(core, format, warnings);
		}
		const committed = commitDraft(core);
		if (!directDownload && !copyOnly && format === 'xlsx') {
			const finish = await core.vba.beginWorkbookSave(reason === 'saveAs');
			if (finish === false || core.workbook !== workbook) return;
			finishSave = finish;
			checkCopyWarnings(core, format, warnings);
		}
		acknowledge = core.recovery?.saveAcknowledgement();
		chrome?.setSaveState('saving');
		core.host.addEventListener('workbook-change', changed);
		let odsLoss = source === 'ods' && !!committed.warnings.length;
		const bytes = await serializeWorkbook(
			core,
			committed,
			flat ? 'fods' : format,
			packageKind,
			() => {
				odsLoss = true;
			},
			basicCopy?.basicModules,
		);
		if (core.workbook !== workbook) return;
		if (basicCopy && !basicCopy.current()) {
			chrome?.setSaveState(core.dirty.dirty ? 'dirty' : 'saved');
			return;
		}
		checkCopyWarnings(core, format, warnings);
		if (format === 'ods' && !copyOnly && odsLoss) {
			const confirmed = await confirmCopy(
				core,
				copyMessage(
					core.ctx.t(
						'Some workbook features cannot be preserved in .ods. Save a separate copy and keep the original open?',
					),
				),
			);
			if (core.workbook !== workbook) return;
			if (!confirmed) {
				chrome?.setSaveState(core.dirty.dirty ? 'dirty' : 'saved');
				return;
			}
			copyOnly = true;
		}
		checkCopyWarnings(core, format, warnings);
		// Flat XML is always a separate export. Keep recovery data and the original
		// binding even when the workbook uses only supported OpenDocument features.
		copyOnly ||= flat;
		const extension = flat
			? 'fods'
			: (outputExtensions.get(bytes) ?? savedExtension(core, format, packageKind));
		name = withExtension(name, extension);
		const converted = convertedSource(committed);
		if ((copyOnly || converted) && name.toLowerCase() === core.fileName.toLowerCase())
			name = core.ctx.t('Copy of {name}', { name });
		// A storage session updates its current file in place on Save, regardless of
		// the suggested name. Ask for a copy whenever conversion changes its type.
		const writeReason =
			copyOnly || converted ? 'saveAs' : documentSaveReason(core.fileName, name, reason);
		if (storage) {
			const result = await saveToStorageResult(storage, bytes, {
				...documentSaveMeta(name, writeReason, workbookMime(name)),
				...(copyOnly ? { keepOriginal: true } : {}),
				onProgress: (progress) => {
					if (core.workbook !== workbook) return;
					chrome?.setSaveState(
						'saving',
						saveProgressLabel(progress, (text) => core.ctx.t(text)),
					);
				},
			});
			name = result.fileName;
			copyOnly ||= result.keepOriginal;
		} else downloadBytes(core.host.ownerDocument, bytes, name);
		persisted = true;
		if (!directDownload && !copyOnly && core.workbook === committed)
			rememberSaveFormat(committed, format);
		if (
			core.workbook === workbook &&
			workbook &&
			!copyOnly &&
			packageKind &&
			(extension === 'xlsx' ||
				extension === 'xlsm' ||
				extension === 'xltx' ||
				extension === 'xltm' ||
				extension === 'xlam')
		)
			workbook.format = extension;
		if (!copyOnly && !directDownload && core.workbook === workbook && name !== core.fileName) {
			core.fileName = name;
			chrome?.fileNameChanged();
			const saved = saveFormat(name);
			const extension = extensionOf(name);
			if (
				(extension === 'xlsx' || extension === 'ods') &&
				(source === 'xls' ||
					source === 'xlsb' ||
					source === 'csv' ||
					(source === 'ods' && saved === 'ods'))
			)
				core.shell?.toast(
					core.ctx.t(
						saved === 'ods'
							? 'Saved as an OpenDocument Spreadsheet (.ods): {name}. Some features of the original format may differ.'
							: 'Saved as an Excel Workbook (.xlsx): {name}. Some features of the original format may differ.',
						{ name },
					),
					'info',
				);
		}
	} catch (error) {
		if (core.workbook === workbook) chrome?.setSaveState(core.dirty.dirty ? 'dirty' : 'saved');
		throw error;
	} finally {
		try {
			if (finishSave && core.workbook === workbook) await finishSave(persisted);
		} finally {
			core.host.removeEventListener('workbook-change', changed);
			saving.delete(core);
		}
	}
	if (core.workbook !== workbook) return;
	if (copyOnly || directDownload) {
		chrome?.setSaveState(core.dirty.dirty ? 'dirty' : 'saved');
		return;
	}
	if (edited) return chrome?.setSaveState('dirty');
	acknowledge?.(name);
	core.dirty.set(false);
	chrome?.setSaveState(storage ? 'saved' : 'saved-local');
}

export interface FileCommandOptions {
	chrome?: FileChrome;
	openBackstage?(page: 'saveAs'): void;
	/** Share's default: the Share dialog. */
	openShare?(): void;
}

/** The command id (`hiddenActions` / capability id) of each File command. */
const FILE_COMMAND_IDS: Record<FileCommand, string> = {
	new: 'file.new',
	open: 'file.open',
	save: 'file.save',
	saveAs: 'file.save-as',
	export: 'file.export',
	exportCsv: 'file.export-csv',
	print: 'file.print',
	share: 'file.share',
	close: 'file.close',
};

/** Runs a File command unless a host cancels the `file-command` event to handle it itself. */
export async function runFileCommand(
	core: EditorCore,
	command: FileCommand,
	fileName: string | undefined,
	options: FileCommandOptions = {},
): Promise<void> {
	// A command a host capability removed (`save: false` and so on) never runs from any entry
	// point: no `file-command`, no `storage` call.
	if (core.customization.commands.has(FILE_COMMAND_IDS[command])) return;
	if ((command === 'save' || command === 'saveAs') && saving.has(core)) return;
	if (!announceFileCommand(core.host, command, fileName)) return;
	const { chrome } = options;
	try {
		switch (command) {
			case 'new':
				if (
					core.dirty.dirty &&
					!(await confirmDiscard(core, 'Discard unsaved changes and start a new workbook?'))
				)
					return;
				return newInto(core, chrome);
			case 'open': {
				if (
					core.dirty.dirty &&
					!(await confirmDiscard(core, 'Discard unsaved changes and open another workbook?'))
				)
					return;
				const storage = core.storage;
				const file = storage?.open
					? await storage
							.open()
							.then((opened) => opened && { bytes: opened.bytes, name: opened.fileName })
					: await pickFile(core.host.shadowRoot ?? core.host);
				if (file) await loadInto(core, file.bytes, file.name, chrome);
				return;
			}
			case 'save':
				return await saveDownload(core, chrome);
			case 'saveAs': {
				const name = (fileName ?? '').trim();
				if (!name) return options.openBackstage?.('saveAs');
				return await saveDownload(core, chrome, 'saveAs', name);
			}
			case 'export':
				return await exportFile(core, fileName, 'xlsx');
			case 'exportCsv':
				return await exportFile(core, fileName, 'csv');
			case 'share':
				return options.openShare?.();
			case 'close': {
				const closing = core.workbook;
				if (!(await core.vba.beforeWorkbookClose()) || core.workbook !== closing) return;
				if (
					core.dirty.dirty &&
					!(await confirmDiscard(core, 'Discard unsaved changes and close this workbook?'))
				)
					return;
				if (core.workbook !== closing) return;
				core.loadGeneration++;
				core.setWorkbook(undefined);
				core.fileName = DEFAULT_FILE_NAME;
				chrome?.fileNameChanged();
				chrome?.setSaveState('saved');
				core.requestRender();
				return;
			}
			case 'print':
				if (!core.workbook) return;
				return printWorkbook(
					core.host.ownerDocument,
					core.workbook,
					core.activeSheet,
					core.fileName,
					await core.hostFonts.printFonts(),
				);
		}
	} catch (cause) {
		reportError(core, cause);
	}
}
