/**
 * Saves a project model into its package and creates a project for a package that has none. The
 * package change is `setVbaProjectInPackage` of `ooxml-core/opc/vba`, which keeps the trust rule:
 * the file type becomes macro-enabled when a project is added, and a changed project's signatures
 * are dropped with a `signatures-removed` notice (Office cannot re-sign it here).
 */
import { createVbaProject, VBA_DOCUMENT_BASES, type VbaHost } from '@christophervr/ole2/vba';
import { inspectVbaPackage, type VbaEditNotice } from '../opc/vba';
import type { ZipLimits } from '../opc/zip-limits';
import { bytesReader, editVbaSnapshot } from '../opc/vba-edit-apply';
import { prepareVbaEdit } from '../opc/vba-edit';
import { sameBytes } from '../opc/diff-packages';
import { ribbonCallbackEdits } from '../opc/ribbon-callbacks';
import { wordMacroEdits } from '../docx/word-macro-bindings';
import { DEFAULT_ZIP_LIMITS } from '../opc/zip-limits';
import { VbaModelError } from './errors';
import { resolveVbaModelLimits, type VbaModelLimits } from './limits';
import { checkVbaModuleName, vbaNameProblemMessage } from './names';
import { VbaProjectModel } from './project';
import { matchesProjectSource, projectModel, rememberSavedProject } from './project-state';
import type { VbaHostProduct } from './types';

/** Plain names follow the host's default base classes. Excel chart sheets
 * use the Chart class even when they are interleaved with worksheets. */
export type VbaDocumentModule = string | { readonly kind: 'chart'; readonly name: string };

export interface CreateVbaProjectOptions {
	/** The project name; `VBAProject` (`Project` in Word) by default. */
	readonly name?: string;
	/**
	 * The document modules: Excel's workbook module first, then one per sheet, by code name
	 * (`ThisWorkbook`, `Sheet1`, ...); Word's `ThisDocument`. The host's defaults otherwise.
	 */
	readonly documentModules?: readonly VbaDocumentModule[];
	readonly limits?: Partial<VbaModelLimits>;
}

/** A new, empty project for a document of `host` that has none yet (the Macros dialog's Create). */
export function createVbaProjectModel(
	host: VbaHostProduct,
	options: CreateVbaProjectOptions = {},
): VbaProjectModel {
	const limits = resolveVbaModelLimits(options.limits);
	const names = options.documentModules ?? [];
	const seen: string[] = [];
	for (const [index, entry] of names.entries()) {
		if (typeof entry !== 'string' && (host !== 'excel' || index === 0 || entry.kind !== 'chart'))
			throw new VbaModelError(
				'invalid-argument',
				'A chart module must follow an Excel workbook module.',
			);
		const name = typeof entry === 'string' ? entry : entry.name;
		const problem = checkVbaModuleName(name, { modules: seen });
		if (problem) throw new VbaModelError('invalid-name', vbaNameProblemMessage(problem));
		seen.push(name);
	}
	if (names.length > limits.maxModules)
		throw new VbaModelError(
			'limit-exceeded',
			`A project holds at most ${limits.maxModules} modules.`,
		);
	const project = createVbaProject({
		host: host satisfies VbaHost,
		...(options.name === undefined ? {} : { name: options.name }),
		...(options.documentModules && {
			documentModules: names.map((item) =>
				typeof item === 'string' ? item : { name: item.name, base: VBA_DOCUMENT_BASES.excelChart },
			),
		}),
	});
	return projectModel({
		project,
		host,
		limits,
		signature: { signed: false, parts: [] },
		created: true,
	});
}

export interface SaveVbaProjectOptions {
	/** The main part the product loaded (see `VbaEditOptions.mainPart`). */
	readonly mainPart?: string;
	/**
	 * Word only: keep the document's VBA supplemental data (`vbaData.xml`, its macro key and
	 * toolbar bindings) with the changed project, as Word does. Default true; false resets it.
	 */
	readonly keepWordVbaData?: boolean;
	/** Limits on the package archive; the shared ZIP defaults otherwise. */
	readonly zip?: ZipLimits;
}

export interface SaveVbaProjectResult {
	/** The package; the input itself when the project did not change. */
	readonly bytes: Uint8Array;
	readonly changed: boolean;
	/** What the save did that the user should be told (`signatures-removed` above all). */
	readonly notices: readonly VbaEditNotice[];
	/** The file extension (no dot) the saved package should carry, when it changed. */
	readonly extension?: string;
}

/** PowerPoint stages its package and optional encryption together. Publish
 * the new callback baseline only when that exact project has been saved. */
export function preparePresentationProject(project: VbaProjectModel) {
	if (project.host !== 'powerpoint' || project.locked)
		throw new VbaModelError('invalid-argument', 'An editable presentation project is required.');
	const revision = project.editRevision;
	const bytes = project.toBytes();
	const requireCurrent = () => {
		if (revision !== project.editRevision)
			throw new VbaModelError('invalid-argument', 'The VBA project changed while saving.');
	};
	return {
		vbaProject: new Uint8Array(bytes),
		vbaBindings(current: Uint8Array | null, replacement: Uint8Array) {
			requireCurrent();
			if (!sameBytes(bytes, replacement) || (current && !matchesProjectSource(project, current)))
				throw new VbaModelError(
					'invalid-argument',
					'The presentation contains a different VBA project.',
				);
			return {
				renames: current ? project.qualifiedProcedureRenames(current) : new Map<string, string>(),
				commit() {
					requireCurrent();
					rememberSavedProject(project, bytes);
				},
			};
		},
	};
}

/**
 * Writes `project` into the package it was read from (or adds it to one without a project). An
 * unchanged project leaves the package as it is.
 */
export async function saveVbaProject(
	input: Uint8Array | ArrayBuffer,
	project: VbaProjectModel,
	options: SaveVbaProjectOptions = {},
): Promise<SaveVbaProjectResult> {
	if (!(project instanceof VbaProjectModel))
		throw new VbaModelError(
			'invalid-argument',
			'Save a project read or created by ooxml-core/vba.',
		);
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	if (!project.changed) return { bytes, changed: false, notices: [] };
	const revision = project.editRevision;
	const requireCurrent = () => {
		if (project.editRevision !== revision)
			throw new VbaModelError('invalid-argument', 'The VBA project changed while saving.');
	};
	// Inspect and edit the same package snapshot across asynchronous ZIP reads.
	const snapshot = new Uint8Array(bytes);
	options = { ...options };
	const source = await bytesReader(snapshot, { ...options.zip });
	const info = await inspectVbaPackage(source.reader, options.mainPart);
	requireCurrent();
	if (info.product !== project.host || info.suspicious || !info.isPackageMain)
		throw new VbaModelError(
			'invalid-argument',
			'This package cannot safely accept the VBA project.',
		);
	const replacement = project.toBytes();
	let renames: ReadonlyMap<string, string> = new Map();
	if (info.partName) {
		const current = await source.part(info.partName);
		requireCurrent();
		if (current && sameBytes(current, replacement) && options.keepWordVbaData !== false) {
			rememberSavedProject(project, replacement);
			return { bytes: snapshot, changed: false, notices: [] };
		}
		if (!current || !matchesProjectSource(project, current))
			throw new VbaModelError(
				'invalid-argument',
				'The document contains a different VBA project. Save a separate copy to keep both versions.',
			);
		renames = project.qualifiedProcedureRenames(current);
	}
	const keepData = project.host === 'word' && options.keepWordVbaData !== false;
	if (keepData && info.dataParts.length > 1)
		throw new VbaModelError('invalid-argument', 'The document has conflicting VBA event bindings.');
	const originalData =
		keepData && info.dataParts[0] ? await source.part(info.dataParts[0]) : undefined;
	if (keepData && info.dataParts.length && !originalData)
		throw new VbaModelError('invalid-argument', 'The document’s VBA event bindings are missing.');
	const word =
		project.host === 'word' && info.mainPart && renames.size
			? await wordMacroEdits(source.reader, info.mainPart, originalData, project.name, renames)
			: undefined;
	const data = word?.data ?? originalData;
	const limit = options.zip?.maxEntryBytes ?? DEFAULT_ZIP_LIMITS.maxEntryBytes;
	if (data && data.byteLength > limit)
		throw new VbaModelError('limit-exceeded', 'The Word macro data exceeds the package limit.');
	requireCurrent();
	const plan = prepareVbaEdit(replacement, {
		...(options.mainPart ? { mainPart: options.mainPart } : {}),
		...(data === undefined ? {} : { wordVbaData: data }),
	});
	const { bytes: saved, edit } = await editVbaSnapshot(source, async (reader) => {
		const edit = await plan(reader);
		const ribbons = await ribbonCallbackEdits(reader, renames);
		if (!ribbons.size && !word?.edits.size) return edit;
		const writes = new Map(edit.writes);
		const encoder = new TextEncoder();
		for (const [path, { xml }] of [...ribbons, ...(word?.edits ?? [])]) {
			const content = encoder.encode(xml);
			if (edit.removes.has(path) || writes.has(path) || content.byteLength > limit)
				throw new VbaModelError('invalid-argument', 'The macro bindings cannot be updated safely.');
			writes.set(path, content);
		}
		requireCurrent();
		return { ...edit, writes };
	});
	requireCurrent();
	rememberSavedProject(project, replacement);
	return {
		bytes: saved,
		changed: true,
		notices: edit.notices,
		...(edit.extension ? { extension: edit.extension } : {}),
	};
}
