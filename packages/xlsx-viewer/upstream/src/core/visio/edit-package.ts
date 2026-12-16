import { OFFICE_ZIP_DATE } from '../opc/reproducible';
import { writeZipIncrementalSync, type ZipArchiveIndex } from '../opc/zip-archive';
import { COMPRESSED_MEDIA, tryIndexZipArchive } from '../opc/zip-save';
import { inspectZipHeaders } from '../opc/zip-headers';
import JSZip from 'jszip';
import { elements } from '../xml/index';
import { VisioPackage } from './package';
import { fail, decodePath, type VisioPackageLimits } from './package-common';
import {
	DRAWING_MACRO_MAIN,
	EDITABLE_MAIN_TYPES,
	STENCIL_MAIN,
	STENCIL_MACRO_MAIN,
} from './package-kind';
import { isVbaProjectPartName } from '../opc/vba-sign';
import { refuseUntrustedVisioVba } from './vba';
import { isSignaturePart } from '../opc/signature/index';
import { related, indexedPart, visioXml } from './parts';
import { attribute, children } from './sheet';

interface EditableArchiveBase {
	readonly base: ZipArchiveIndex;
	readonly originalParts: ReadonlyMap<string, Uint8Array>;
}

/**
 * Maps a `parts` map returned by {@link openEditablePackage} to its indexed source archive so
 * {@link writeEditedPackage} copies untouched entries verbatim without re-compressing them.
 * `null` means the source archive could not be indexed (ZIP64 / unsupported method) and must
 * fall back to JSZip.
 */
const editableArchiveBases = new WeakMap<
	ReadonlyMap<string, Uint8Array>,
	EditableArchiveBase | null
>();

/**
 * Recheck the emitted headers for a rewrite of known page XML. The input's metadata and other
 * payloads already passed admission, and the page writer inspected each replacement's XML.
 * A structural edit or an unsupported source archive still needs the full post-save check.
 */
export function verifyPageRewrite(
	bytes: Uint8Array,
	parts: ReadonlyMap<string, Uint8Array>,
	pages: ReadonlySet<string>,
	dirty: ReadonlyMap<string, Element>,
	limits: VisioPackageLimits,
	check: () => void,
): boolean {
	const original = editableArchiveBases.get(parts)?.originalParts;
	if (!original || original.size !== parts.size) return false;
	for (const path of dirty.keys()) if (!pages.has(path)) return false;
	for (const [path, data] of parts) {
		check();
		if (!original.has(path) || (!dirty.has(path) && original.get(path) !== data)) return false;
	}
	inspectZipHeaders(bytes, limits, fail, check);
	return true;
}

export async function openEditablePackage(
	bytes: Uint8Array,
	limits: VisioPackageLimits,
	check: () => void,
	stencil = false,
	preopened?: VisioPackage,
): Promise<{
	pkg: VisioPackage;
	parts: Map<string, Uint8Array>;
	pages: Map<string, string>;
	mainType: string;
}> {
	// An edit copies the parts it changes, so each part it reads is charged twice.
	const pkg = preopened ?? (await VisioPackage.open(bytes, limits, 2));
	const types = await pkg.readXml('[Content_Types].xml', 'Types');
	if (types.namespaceURI !== 'http://schemas.openxmlformats.org/package/2006/content-types')
		fail('INVALID_CONTENT_TYPES', 'Invalid content type namespace.');
	for (const node of elements(types))
		if (
			node.namespaceURI !== types.namespaceURI ||
			!['Default', 'Override'].includes(node.localName)
		)
			fail('INVALID_CONTENT_TYPES', 'Invalid content type element.');
	const documentPart = await related(pkg, '', 'document');
	if (!documentPart) fail('INVALID_DOCUMENT', 'Missing Visio document part.');
	const overrides = elements(types).filter(
		(node) => node.localName === 'Override' && attribute(node, 'PartName') === `/${documentPart}`,
	);
	const mainType = overrides[0]?.getAttribute('ContentType') ?? '';
	if (
		overrides.length !== 1 ||
		(stencil
			? mainType !== STENCIL_MAIN && mainType !== STENCIL_MACRO_MAIN
			: !EDITABLE_MAIN_TYPES.has(mainType))
	)
		fail(
			'UNSUPPORTED_FORMAT',
			stencil
				? 'Editing requires a .vssx or .vssm stencil.'
				: 'Editing supports only VSDX and VSDM drawing packages.',
		);
	// Signatures and macros are opaque parts: signatures are dropped before an edit
	// (prepareVisioPackageForEdit) and the VBA project is carried byte for byte, never run.
	const macroEnabled = mainType === DRAWING_MACRO_MAIN || mainType === STENCIL_MACRO_MAIN;
	const parts = new Map<string, Uint8Array>();
	for (const path of pkg.paths()) {
		check();
		const decoded = decodePath(path);
		// A VBA project in a package that does not advertise macros, or a signature part that
		// preparation could not recognise, is an inconsistent package: never carry it along.
		if (!macroEnabled && isVbaProjectPartName(decoded))
			fail('UNSUPPORTED_EDIT_PACKAGE', 'The package has a VBA project but is not macro-enabled.');
		if (isSignaturePart(decoded))
			fail('UNSUPPORTED_EDIT_PACKAGE', 'The package still has digital signature parts.');
		// Defense in depth: preparation strips digital signatures (standard and non-standard);
		// any remaining signature relationship, or a VBA relationship in a package that does not
		// advertise macros, would be saved as stale or inconsistent data, so refuse the edit.
		if (path === '_rels/.rels' || /(^|\/)_rels\/[^/]+\.rels$/.test(path)) {
			const source =
				path === '_rels/.rels' ? '' : path.replace(/(^|\/)_rels\/([^/]+)\.rels$/, '$1$2');
			for (const rel of (await pkg.relationships(source)).values())
				if (/digital-signature/i.test(rel.type) || (!macroEnabled && /vbaProject/i.test(rel.type)))
					fail(
						'UNSUPPORTED_EDIT_PACKAGE',
						'The package has a signature or VBA part it cannot keep.',
					);
		}
		// Validate size and CRC even for unused opaque parts; never fetch external targets.
		// Package-owned buffers are immutable; callers only replace entries via parts.set().
		parts.set(path, await pkg.readBytes(path));
	}
	// A project the drawing does not trust (related from another part, one of several, unresolved)
	// is never carried byte for byte into the saved package.
	await refuseUntrustedVisioVba(pkg, mainType, documentPart, types);
	const archiveIndex = tryIndexZipArchive(bytes, {
		maxInputBytes: limits.maxInputBytes,
		maxEntries: limits.maxEntries,
		maxEntryBytes: limits.maxEntryBytes,
		maxTotalBytes: limits.maxTotalBytes,
	});
	editableArchiveBases.set(
		parts,
		archiveIndex ? { base: archiveIndex, originalParts: new Map(parts) } : null,
	);
	await visioXml(pkg, documentPart, 'VisioDocument');
	const pagesPart = await related(pkg, documentPart, 'pages', !stencil);
	const pages = new Map<string, string>();
	if (stencil) return { pkg, parts, pages, mainType };
	if (!pagesPart) fail('INVALID_DOCUMENT', 'Missing pages part.');
	const paths = new Set<string>();
	for (const page of children(await visioXml(pkg, pagesPart, 'Pages'), 'Page')) {
		check();
		const id = attribute(page, 'ID');
		if (!id || pages.has(id)) fail('INVALID_PAGE_ID', 'Page IDs must be present and unique.');
		const rels = children(page, 'Rel');
		if (
			rels.length !== 1 ||
			!rels[0]!.getAttributeNS(
				'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
				'id',
			)
		)
			fail('INVALID_RELATIONSHIP', 'Page requires one namespace-qualified relationship ID.');
		const path = await indexedPart(pkg, pagesPart, page, 'page');
		if (paths.has(path)) fail('INVALID_PAGE_ID', 'Multiple pages reference the same page part.');
		paths.add(path);
		pages.set(id, path);
	}
	return { pkg, parts, pages, mainType };
}

/** Bounded emitted output using incremental raw-entry passthrough when possible. */
export function writeEditedPackage(
	parts: ReadonlyMap<string, Uint8Array>,
	maxBytes: number,
	deadline: number,
	check: () => void,
): Promise<Uint8Array> {
	const meta = editableArchiveBases.get(parts);
	if (meta !== null) {
		try {
			check();
			let bytes: Uint8Array;
			if (meta) {
				const deletes = new Set<string>();
				for (const name of meta.base.order) {
					if (!parts.has(name)) deletes.add(name);
				}
				const updates = new Map<string, Uint8Array>();
				for (const [path, partBytes] of parts) {
					check();
					const baseEntry = meta.base.entries.get(path);
					const canPassthrough =
						baseEntry !== undefined &&
						meta.originalParts.get(path) === partBytes &&
						(baseEntry.method !== 0 ||
							baseEntry.uncompressedSize === 0 ||
							COMPRESSED_MEDIA.test(path));
					if (!canPassthrough) {
						updates.set(path, partBytes);
					}
				}
				bytes = writeZipIncrementalSync(meta.base, updates, deletes, {
					level: 3,
					date: OFFICE_ZIP_DATE,
				});
			} else {
				for (const _ of parts.keys()) check();
				bytes = writeZipIncrementalSync(null, parts, undefined, {
					level: 3,
					date: OFFICE_ZIP_DATE,
				});
			}
			check();
			if (bytes.byteLength > maxBytes) {
				fail('LIMIT_EDIT_OUTPUT', 'Saved package exceeds output limit.');
			}
			return Promise.resolve(bytes);
		} catch (error) {
			if (!(error instanceof RangeError)) return Promise.reject(error);
			// Fall back to JSZip for archives exceeding 32-bit ZIP limits (>65,535 entries or >4 GiB).
		}
	}
	const zip = new JSZip();
	for (const [path, bytes] of parts) {
		check();
		// One date for every entry, 1980-01-01 as Visio writes, so equal parts give equal bytes.
		zip.file(path, bytes, { createFolders: false, date: OFFICE_ZIP_DATE });
	}
	return new Promise((resolve, reject) => {
		const stream = zip.generateInternalStream({
			type: 'uint8array',
			compression: 'DEFLATE',
			compressionOptions: { level: 3 },
			streamFiles: true,
		});
		let chunks: Uint8Array[] = [];
		let size = 0;
		let settled = false;
		const abort = (error: unknown) => {
			if (settled) return;
			settled = true;
			stream.pause();
			chunks = [];
			clearTimeout(timer);
			reject(error);
		};
		const timer = setTimeout(
			() => {
				try {
					fail('LIMIT_RUNTIME', 'Visio edit deadline exceeded.');
				} catch (error) {
					abort(error);
				}
			},
			Math.max(1, deadline - Date.now()),
		);
		stream
			.on('data', (chunk: Uint8Array) => {
				if (settled) return;
				try {
					check();
					size += chunk.length;
					if (size > maxBytes) fail('LIMIT_EDIT_OUTPUT', 'Saved package exceeds output limit.');
					chunks.push(chunk);
				} catch (error) {
					abort(error);
				}
			})
			.on('error', abort)
			.on('end', () => {
				if (settled) return;
				try {
					check();
					const bytes = new Uint8Array(size);
					let offset = 0;
					for (const chunk of chunks) {
						bytes.set(chunk, offset);
						offset += chunk.length;
					}
					settled = true;
					clearTimeout(timer);
					chunks = [];
					resolve(bytes);
				} catch (error) {
					abort(error);
				}
			})
			.resume();
	});
}
