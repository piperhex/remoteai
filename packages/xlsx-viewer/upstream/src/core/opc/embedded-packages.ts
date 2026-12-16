import { declaredEntrySize, DEFAULT_ZIP_LIMITS, openZip, type ZipLimits } from './zip-limits';
import { generateZipIncremental, snapshotZipForIncrementalSave } from './zip-save';
import { partNameKey } from './part-names';
import { assertExclusiveTargets } from './part-references';
import { RELATIONSHIP_TYPES } from './relationship-types';
import { normalizeNamespaceUri } from '../xml/strict-namespace-map';
import { sameBytes } from './diff-packages';
import { officePackageKind } from './office-file-kind';
import { inspectPackageSignatures } from './signature/package';

/** Limits for a host package and each embedded package opened inside it. */
const EMBEDDED_ZIP_LIMITS = {
	label: 'Embedded',
	maxEntries: 20_000,
	maxInputBytes: 200 * 1024 * 1024,
	maxEntryBytes: 200 * 1024 * 1024,
	maxTotalBytes: 500 * 1024 * 1024,
} satisfies ZipLimits;

/** Limits for the nested package itself (default 100 MiB). */
const NESTED_ZIP_LIMITS: ZipLimits = { label: 'Embedded' };

export interface EmbeddedPackage {
	path: string;
	name: string;
	kind: 'docx' | 'xlsx' | 'pptx' | 'vsdx' | 'unsupported';
	bytes: Uint8Array;
}

const nativePath = /^(word|ppt|xl|visio)\/embeddings\/[^/]+$/u;

/** Read a single attachment from the revision its editor will save into. */
export async function readEmbeddedPackage(
	bytes: Uint8Array,
	path: string,
): Promise<EmbeddedPackage> {
	if (!nativePath.test(path)) throw new Error('The embedded document has an unsupported path.');
	const zip = await openZip(bytes, EMBEDDED_ZIP_LIMITS);
	const file = zip.file(path);
	if (!file) throw new Error('The embedded document no longer exists.');
	return {
		path,
		name: path.slice(path.lastIndexOf('/') + 1),
		kind: officePackageKind(path) ?? 'unsupported',
		bytes: await file.async('uint8array'),
	};
}

/** Direct package parts only. CFB-wrapped OLE objects are deliberately not treated as ZIP files. */
export async function listEmbeddedPackages(bytes: Uint8Array): Promise<EmbeddedPackage[]> {
	const zip = await openZip(bytes, EMBEDDED_ZIP_LIMITS);
	const result: EmbeddedPackage[] = [];
	for (const file of Object.values(zip.files)) {
		if (file.dir || !nativePath.test(file.name)) continue;
		const kind = officePackageKind(file.name) ?? 'unsupported';
		result.push({
			path: file.name,
			name: file.name.split('/').pop()!,
			kind,
			bytes: await file.async('uint8array'),
		});
	}
	return result;
}

/** Replace an existing native embedded package without rebuilding its parent document model. */
export async function replaceEmbeddedPackage(
	parent: Uint8Array,
	path: string,
	child: Uint8Array,
): Promise<Uint8Array> {
	if (!nativePath.test(path) || !officePackageKind(path))
		throw new Error('Only native Office package embeddings can be saved back');
	if (
		parent.length > EMBEDDED_ZIP_LIMITS.maxInputBytes ||
		child.length > DEFAULT_ZIP_LIMITS.maxInputBytes
	)
		throw new Error('This document is too large to save as an attachment.');
	// The inspected bytes and the saved bytes must belong to the same revision,
	// even when the host owns the buffers and edits again during an async read.
	parent = new Uint8Array(parent);
	child = new Uint8Array(child);
	const zip = await openZip(parent, EMBEDDED_ZIP_LIMITS);
	const entry = zip.file(path);
	if (!entry) throw new Error('The embedded document no longer exists');
	const original = await entry.async('uint8array');
	if (sameBytes(original, child)) return parent;
	const total = Object.values(zip.files).reduce((sum, file) => sum + declaredEntrySize(file), 0);
	if (total - original.length + child.length > EMBEDDED_ZIP_LIMITS.maxTotalBytes)
		throw new Error('The attachment would exceed the parent document size limit.');
	if ((await inspectPackageSignatures(zip)).hasSignatures)
		throw new Error(
			'Replacing the embedded file would invalidate the parent signature. Save a copy.',
		);
	const nested = await openZip(child, NESTED_ZIP_LIMITS);
	if (!nested.file('[Content_Types].xml'))
		throw new Error('The replacement is not an Office package');
	// The parent still declares the original package type. A macro-enabled
	// replacement needs its own file, not a mismatched embedded package.
	const { inspectVbaPackage, officeFileExtension, zipPackageReader } = await import('./vba');
	let referenced = false;
	await assertExclusiveTargets(zipPackageReader(zip), new Set([partNameKey(path)]), (role) => {
		const type = normalizeNamespaceUri(role);
		if (
			referenced ||
			(type !== RELATIONSHIP_TYPES.package && type !== RELATIONSHIP_TYPES.oleObject)
		)
			return false;
		referenced = true;
		return true;
	});
	const previous = await openZip(original, NESTED_ZIP_LIMITS);
	if ((await inspectPackageSignatures(previous)).hasSignatures)
		throw new Error('The embedded file is signed. Download a separate copy to keep the original.');
	const before = await inspectVbaPackage(zipPackageReader(previous));
	const info = await inspectVbaPackage(zipPackageReader(nested));
	const extension = officeFileExtension(info.mainContentType);
	if (
		!extension ||
		extension !== officeFileExtension(before.mainContentType) ||
		!path.toLowerCase().endsWith(`.${extension}`)
	)
		throw new Error(
			'The embedded document changed format. Download a separate copy to keep your edits.',
		);
	const sheets = new Set(info.macroSheetParts);
	const related = new Set(info.relatedParts);
	if (
		before.suspicious ||
		info.suspicious ||
		(before.trusted && (!info.trusted || before.partName !== info.partName)) ||
		before.relatedParts.some((name) => !related.has(name)) ||
		(before.signed && !info.signed) ||
		before.macroSheetParts.some((name) => !sheets.has(name))
	)
		throw new Error('The embedded file could lose macros or signatures. Download a separate copy.');
	if (before.signed) {
		const { preservedOfficeExtension } = await import('./vba-edit-apply');
		await preservedOfficeExtension(original, child, NESTED_ZIP_LIMITS);
	} else {
		if (info.partName) {
			const project = nested.file(info.partName);
			if (!project || !declaredEntrySize(project))
				throw new Error('The embedded document has an empty VBA project.');
		}
		// Unsigned VBA code can be edited. The embedded editors carry XLM sheets
		// and companion data opaquely and must not substitute their payloads.
		for (const name of new Set([...before.macroSheetParts, ...before.dataParts])) {
			const old = await previous.file(name)?.async('uint8array');
			const next = await nested.file(name)?.async('uint8array');
			if (!old || !next || !sameBytes(old, next))
				throw new Error('The embedded document changed a protected macro part. Save a copy.');
		}
	}
	const snapshot = snapshotZipForIncrementalSave(zip, parent, EMBEDDED_ZIP_LIMITS);
	zip.file(path, child, { createFolders: false });
	const output = await generateZipIncremental(zip, snapshot);
	if (output.length > EMBEDDED_ZIP_LIMITS.maxInputBytes)
		throw new Error('The updated parent document exceeds the file size limit.');
	return output;
}
