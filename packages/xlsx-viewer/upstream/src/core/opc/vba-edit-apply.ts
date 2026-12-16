/**
 * Applies a VBA package edit to a package held in memory, in JSZip or as ZIP bytes.
 */
import type JSZip from 'jszip';
import { decodeXmlPartText } from '../xml/decode';
import {
	indexZipArchive,
	inflateZipEntry,
	writeZipIncrementalSync,
	type ZipArchiveIndex,
	type ZipArchiveLimits,
} from './zip-archive';
import { openZip } from './zip-limits';
import { sameBytes } from './diff-packages';
import { macroParts } from './macro-parts';
import { inspectSignatureParts } from './signature/package';
import { prepareVbaEdit } from './vba-edit';
import type { VbaEditOptions, VbaPackageEdit } from './vba-edit-plan';
import { officeFileExtension } from './vba-content-types';
import {
	inspectVbaPackage,
	zipPackageReader,
	type VbaPackageInfo,
	type VbaPackageReader,
} from './vba-part';

/** Applies a plan to parts kept in memory (XML is stored as UTF-8 bytes). */
export function applyVbaEditToParts(parts: Map<string, Uint8Array>, edit: VbaPackageEdit): void {
	for (const name of edit.removes) parts.delete(name);
	const encoder = new TextEncoder();
	for (const [name, data] of edit.writes)
		parts.set(name, typeof data === 'string' ? encoder.encode(data) : data);
}

/** Applies a plan to an open JSZip package. */
export function applyVbaEditToZip(zip: JSZip, edit: VbaPackageEdit): void {
	for (const name of edit.removes) zip.remove(name);
	for (const [name, data] of edit.writes) zip.file(name, data, { createFolders: false });
}

export interface SetVbaProjectOptions extends VbaEditOptions {
	/** Limits on the package archive (entry count, sizes); the shared ZIP defaults otherwise. */
	zip?: ZipArchiveLimits;
}

/** A reader over package bytes: the archive index when it takes them, else JSZip. */
export async function bytesReader(
	input: Uint8Array,
	limits: ZipArchiveLimits,
): Promise<
	{
		reader: VbaPackageReader;
		part(name: string): Uint8Array | undefined | Promise<Uint8Array>;
	} & ({ archive: ZipArchiveIndex } | { zip: JSZip })
> {
	const archive = indexZipArchive(input, limits);
	if (!archive) {
		// ZIP64 and other archives the index does not take go through JSZip.
		const zip = await openZip(input, limits);
		return {
			reader: zipPackageReader(zip),
			zip,
			part: (name) => zip.file(name)?.async('uint8array'),
		};
	}
	let read = 0;
	const part = (name: string) => {
		const entry = archive.entries.get(name);
		if (!entry || entry.directory) return undefined;
		const bytes = inflateZipEntry(entry, { limits, alreadyRead: read, verifyCrc: true });
		read += bytes.byteLength;
		return bytes;
	};
	// Macro and package signature inspection share the same bounded XML reads.
	const metadata = new Map<string, string>();
	const reader: VbaPackageReader = {
		names: archive.order.filter((name) => !archive.entries.get(name)?.directory),
		text(name) {
			const cached = metadata.get(name);
			if (cached !== undefined) return cached;
			const bytes = part(name);
			if (!bytes) return undefined;
			const text = decodeXmlPartText(bytes, true);
			if (name === '[Content_Types].xml' || /\.rels$/i.test(name)) metadata.set(name, text);
			return text;
		},
	};
	return { reader, archive, part };
}

/** A content-only edit cannot change the Office format or rewrite a VBA project. */
export async function preservedOfficeExtension(
	original: Uint8Array,
	edited: Uint8Array,
	limits: ZipArchiveLimits = {},
): Promise<string> {
	const source = await bytesReader(original, limits);
	if ((await inspectSignatureParts(source.reader)).hasSignatures && !sameBytes(original, edited))
		throw new Error('Editing this signed package requires a separate copy to keep its signature.');
	const target = await bytesReader(edited, limits);
	const before = await inspectVbaPackage(source.reader);
	const after = await inspectVbaPackage(target.reader);
	const extension = requireSameMacroRelationships(before, after);
	const previousParts = await macroParts(source.reader, before);
	const nextParts = await macroParts(target.reader, after);
	if (previousParts.metadata !== nextParts.metadata)
		throw new Error(
			'The edit would change a macro, custom ribbon, shortcut or toolbar relationship. Keep the original file.',
		);
	for (const name of previousParts.parts) {
		const previous = await source.part(name);
		const next = await target.part(name);
		if (!previous || !next || !sameBytes(previous, next))
			throw new Error(
				previousParts.customizationParts.has(name)
					? 'The edit would change a custom ribbon, image, keyboard shortcut or toolbar. The original is unchanged.'
					: 'The edit would change macros or their signatures. The original is unchanged.',
			);
	}
	return extension;
}

/** Edits to document content must leave the destination's project graph intact. */
export function requireSameMacroRelationships(
	before: VbaPackageInfo,
	after: VbaPackageInfo,
): string {
	const extension = officeFileExtension(before.mainContentType);
	if (!extension || extension !== officeFileExtension(after.mainContentType))
		throw new Error('The edit would change the Office file format. Save a separate copy.');
	const sameParts = (a: readonly string[], b: readonly string[]) => {
		const names = new Set(b);
		return a.length === b.length && a.every((name) => names.has(name));
	};
	if (
		before.suspicious ||
		after.suspicious ||
		before.partName !== after.partName ||
		!sameParts(before.signatureParts, after.signatureParts) ||
		!sameParts(before.dataParts, after.dataParts) ||
		!sameParts(before.macroSheetParts, after.macroSheetParts)
	)
		throw new Error(
			'The edit cannot safely preserve the macro relationships. The original is unchanged.',
		);
	return extension;
}

/**
 * Applies the VBA edit plan to package bytes, copying every entry the
 * plan does not touch without recompressing it.
 */
export async function setVbaProjectInPackage(
	input: Uint8Array,
	project: Uint8Array | null,
	options: SetVbaProjectOptions = {},
): Promise<{ bytes: Uint8Array; edit: VbaPackageEdit }> {
	const plan = prepareVbaEdit(project, options);
	const source = await bytesReader(new Uint8Array(input), { ...options.zip });
	return editVbaSnapshot(source, plan);
}

/** The model saver has already inspected this snapshot and checked its project identity. */
export async function editVbaSnapshot(
	source: Awaited<ReturnType<typeof bytesReader>>,
	plan: ReturnType<typeof prepareVbaEdit>,
): Promise<{ bytes: Uint8Array; edit: VbaPackageEdit }> {
	const edit = await plan(source.reader);
	if ('zip' in source) {
		applyVbaEditToZip(source.zip, edit);
		const bytes = await source.zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
		return { bytes, edit };
	}
	return { bytes: writeZipIncrementalSync(source.archive, edit.writes, edit.removes), edit };
}

/** The macros of package bytes (see {@link inspectVbaPackage}), read without inflating the rest. */
export async function inspectVbaPackageBytes(
	input: Uint8Array,
	limits: ZipArchiveLimits = {},
): Promise<VbaPackageInfo> {
	return inspectVbaPackage((await bytesReader(input, limits)).reader);
}

/**
 * The file extension (no dot) Office gives package bytes, from their main content type: what a
 * saved package should be called (`docm` once a project was added, `xlsx` once it was removed).
 */
export async function officePackageExtension(
	input: Uint8Array,
	limits: ZipArchiveLimits = {},
): Promise<string | undefined> {
	return officeFileExtension((await inspectVbaPackageBytes(input, limits)).mainContentType);
}
