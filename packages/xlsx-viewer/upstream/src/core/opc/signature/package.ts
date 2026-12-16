import type JSZip from 'jszip';
import { buildXml, elements, parseXml } from '../../xml/index';
import { contentTypeForPart, parseContentTypes } from '../content-types';
import { partNameKey } from '../part-names';
import { assertExclusiveTargets } from '../part-references';
import { parseRelationships, relationshipsPartFor, resolvePartPath } from '../relationships';
import { isSignatureContentType, isSignaturePart, isSignatureRelationship } from './detection';
import { zipPackageReader } from '../vba-reader';
import type { VbaPackageReader } from '../vba-part';

function partPath(base: string, target: string): string {
	return resolvePartPath(base, target);
}

function decodedTarget(path: string): string {
	try {
		return decodeURIComponent(path);
	} catch {
		return path;
	}
}

/** Signature metadata only: no cryptographic verification or certificate trust decision. */
export interface PackageSignatures {
	hasSignatures: boolean;
	/** Origin, signature, certificate and relationship parts to remove after an edit. */
	parts: Set<string>;
}

/** Inspect an already bounded package, including signatures outside `_xmlsignatures/`. */
export async function inspectPackageSignatures(zip: JSZip): Promise<PackageSignatures> {
	return inspectSignatureParts(zipPackageReader(zip));
}

/** Inspect signatures without requiring a second ZIP reader or inflating the document. */
export async function inspectSignatureParts(reader: VbaPackageReader): Promise<PackageSignatures> {
	const parts = new Set<string>();
	const names = new Map(reader.names.map((name) => [partNameKey(name), name]));
	// Relationship targets are URIs; a writer may store the item under the decoded name
	// (`certificate one.cer` for `certificate%20one.cer`), and that part is still a signature part.
	const stored = (path: string) =>
		names.get(partNameKey(path)) ?? names.get(partNameKey(decodedTarget(path))) ?? path;
	const types = parseContentTypes(await reader.text(stored('[Content_Types].xml')));
	let hasSignatures = [...types.defaults.values(), ...types.overrides.values()].some(
		isSignatureContentType,
	);
	for (const path of reader.names) {
		if (isSignaturePart(path) || isSignatureContentType(contentTypeForPart(types, path) ?? ''))
			parts.add(path);
	}
	// Overrides can also identify missing parts in an incomplete signed package.
	for (const [path, type] of types.overrides)
		if (isSignatureContentType(type)) parts.add(stored(partPath('', path)));
	const rootRels = parseRelationships(await reader.text(stored('_rels/.rels')));
	for (const rel of rootRels.values()) {
		if (!isSignatureRelationship(rel.type)) continue;
		hasSignatures = true;
		if (rel.mode === 'Internal') parts.add(stored(partPath('', rel.target)));
	}
	// Set iteration visits newly discovered parts too, and terminates on cyclic relationships.
	for (const path of parts) {
		if (!path || path.endsWith('/') || partNameKey(path).endsWith('.rels')) continue;
		const relsPath = stored(relationshipsPartFor(path));
		const xml = await reader.text(relsPath);
		if (xml === undefined) continue;
		parts.add(relsPath);
		for (const rel of parseRelationships(xml).values())
			if (rel.mode === 'Internal' && isSignatureRelationship(rel.type))
				parts.add(stored(partPath(path, rel.target)));
	}
	return { hasSignatures: hasSignatures || parts.size > 0, parts };
}

/** Plan the signature changes before mutating any part, including for incremental ZIP saves. */
export async function signatureRemoval(reader: VbaPackageReader) {
	const signatures = await inspectSignatureParts(reader);
	if (!signatures.hasSignatures) return undefined;
	const keys = new Set(Array.from(signatures.parts, partNameKey));
	await assertExclusiveTargets(
		reader,
		keys,
		(type, _target, source) => isSignatureRelationship(type) && (source === '' || keys.has(source)),
	);
	const writes = new Map<string, string>();
	const removes = new Set<string>();
	for (const path of reader.names) {
		const key = partNameKey(path);
		if (keys.has(key)) removes.add(path);
		if (key !== '_rels/.rels' && key !== '[content_types].xml') continue;
		const document = parseXml((await reader.text(path))!);
		let changed = false;
		for (const node of elements(document.documentElement)) {
			let remove = false;
			if (key === '_rels/.rels' && node.localName === 'Relationship') {
				remove = isSignatureRelationship(node.getAttribute('Type') ?? '');
			} else if (node.localName === 'Default' || node.localName === 'Override') {
				const part = node.getAttribute('PartName');
				remove =
					isSignatureContentType(node.getAttribute('ContentType') ?? '') ||
					(part !== null && (isSignaturePart(part) || keys.has(partNameKey(part))));
			}
			if (remove) {
				document.documentElement.removeChild(node);
				changed = true;
			}
		}
		if (changed) writes.set(path, buildXml(document));
	}
	return { writes, removes };
}

/** Remove invalidated package signatures, preserving unrelated XML and package parts. */
export async function stripPackageSignatures(zip: JSZip): Promise<void> {
	const edit = await signatureRemoval(zipPackageReader(zip));
	if (!edit) return;
	for (const path of edit.removes) zip.remove(path);
	for (const [path, xml] of edit.writes) zip.file(path, xml);
}
