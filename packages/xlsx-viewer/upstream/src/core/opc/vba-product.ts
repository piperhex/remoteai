/**
 * What the product loaders and saves need of the VBA plumbing, in one place behind the
 * `ooxml-core/opc/vba` entry so their eager code is an import and a call: the descriptor and
 * warning a load shows, the project bytes, and a project change applied to an open package.
 */
import type JSZip from 'jszip';
import { decodeXmlPartText } from '../xml/decode';
import { openZip, type ZipLimits } from './zip-limits';
import { planVbaProjectEdit } from './vba-edit';
import { applyVbaEditToZip, setVbaProjectInPackage } from './vba-edit-apply';
import type { ZipArchiveLimits } from './zip-archive';
import type { VbaEditNotice, VbaEditOptions } from './vba-edit-plan';
import {
	inspectVbaPackage,
	vbaDescriptor,
	zipPackageReader,
	type VbaDescriptor,
	type VbaPackageReader,
} from './vba-part';

/** The macros a load reports: the descriptor and the warning to show the user, if any. */
export interface VbaLoad {
	vba?: VbaDescriptor;
	warning?: string;
}

/**
 * Describes the macros of a package a product is loading. `noun` names the file in the warning
 * ("workbook", "document") and `mainPart` the main part the product loaded: a trusted project is
 * kept on save and never run; a project the content type does not declare is never run nor saved
 * as runnable.
 */
export async function readVbaForLoad(
	reader: VbaPackageReader,
	noun: string,
	mainPart?: string,
): Promise<VbaLoad> {
	const vba = vbaDescriptor(await inspectVbaPackage(reader, mainPart));
	if (!vba) return {};
	if (vba.suspicion.includes('unresolved-macro-part'))
		return {
			vba,
			warning: `The ${noun} has missing macro or signature parts. Keep the original file and save edits separately.`,
		};
	if (vba.suspicious)
		return {
			vba,
			warning: `The ${noun} contains VBA code its file type does not declare; it is never run nor saved as runnable.`,
		};
	if (vba.hasProject)
		return {
			vba,
			warning: `The ${noun} contains VBA macros. They are kept on save and do not run automatically.`,
		};
	return { vba };
}

/** The bytes of the package's VBA project, if it has one, read under the ZIP limits. */
export async function vbaProjectBytes(
	input: Uint8Array,
	limits: ZipLimits = {},
): Promise<Uint8Array | undefined> {
	const zip = await openZip(input, limits);
	const { partName } = await inspectVbaPackage(zipPackageReader(zip));
	return partName ? zip.file(partName)?.async('uint8array') : undefined;
}

export interface EditVbaInZipOptions extends VbaEditOptions {
	/** Told what the change did that the user should know, `signatures-removed` above all. */
	onVbaNotices?: (notices: readonly VbaEditNotice[]) => void;
}

/** Replaces, adds (bytes) or removes (`null`) the project of an open package in place. */
export async function editVbaInZip(
	zip: JSZip,
	project: Uint8Array | null,
	options: EditVbaInZipOptions = {},
): Promise<readonly VbaEditNotice[]> {
	const edit = await planVbaProjectEdit(zipPackageReader(zip), project, options);
	applyVbaEditToZip(zip, edit);
	options.onVbaNotices?.(edit.notices);
	return edit.notices;
}

/** A reader over a package whose parts are read as bytes (a bounded package such as Visio's). */
export function bytesPackageReader(pkg: {
	paths(): string[];
	readBytes(name: string): Promise<Uint8Array>;
}): VbaPackageReader {
	const names = pkg.paths();
	const present = new Set(names);
	return {
		names,
		text: async (name) =>
			present.has(name) ? decodeXmlPartText(await pkg.readBytes(name), true) : undefined,
	};
}

/** The item name of the package's VBA project, if it has one. */
export async function vbaProjectPart(reader: VbaPackageReader): Promise<string | undefined> {
	return (await inspectVbaPackage(reader)).partName;
}

interface PackageEditResult {
	readonly changedParts: readonly string[];
	readonly diagnostics: readonly { code: string; message: string }[];
}

/**
 * Changes the project of a package first, then runs `next` on the changed bytes, and reports what
 * both changed (the project's notices as `VBA_*` diagnostics first). Removing an undeclared
 * project this way lets an edit open a package it would otherwise refuse. `mainPart` is the main
 * part `next` will read (see `VbaEditOptions.mainPart`).
 */
export async function changeVbaFirst<R extends PackageEditResult>(
	input: Uint8Array | ArrayBuffer,
	project: Uint8Array | null,
	zip: ZipArchiveLimits,
	next: (bytes: Uint8Array) => Promise<R>,
	mainPart?: string,
): Promise<R> {
	const { bytes, edit } = await setVbaProjectInPackage(
		input instanceof Uint8Array ? input : new Uint8Array(input),
		project,
		{ zip, ...(mainPart ? { mainPart } : {}) },
	);
	const result = await next(bytes);
	return {
		...result,
		changedParts: [...new Set([...edit.writes.keys(), ...edit.removes, ...result.changedParts])],
		diagnostics: [
			...edit.notices.map(({ diagnostic, message }) => ({ code: diagnostic, message })),
			...result.diagnostics,
		],
	};
}
