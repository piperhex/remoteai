import { sha256 } from '../digest/sha256';
import { sameBytes } from '../opc/diff-packages';
import { RELATIONSHIP_TYPES } from '../opc/relationship-types';
import { relationshipsPartFor } from '../opc/relationships';
import { RIBBONS } from '../opc/ribbon-types';
import { sharedWeakMap } from '../opc/shared-state';
import type { Workbook } from './model';
import { SourceIndex } from './read/source-index';
import type { PackageWriter, RelationshipSet } from './write/package-writer';

interface RibbonSource {
	links: string[];
	parts: Map<string, { type: string | undefined; digest: Uint8Array }>;
	withoutRelationships: Set<string>;
}

/** A missing icon or relationship part can leave a valid VBA project unreachable.
 * Only follow RibbonX's own image links, never arbitrary document relationships. */
function ribbonSource(source: SourceIndex): RibbonSource | undefined {
	const ribbon: RibbonSource = { links: [], parts: new Map(), withoutRelationships: new Set() };
	const remember = (name: string) => {
		if (ribbon.parts.has(name)) return;
		const bytes = source.bytes(name);
		if (bytes) ribbon.parts.set(name, { type: source.contentType(name), digest: sha256(bytes) });
	};
	for (const rel of source.rels('').values()) {
		if (!RIBBONS.has(rel.type) || rel.mode === 'External') continue;
		const target = source.target('', rel);
		if (!target || !source.has(target)) continue;
		ribbon.links.push(JSON.stringify([rel.type, rel.target]));
		if (ribbon.parts.has(target)) continue;
		remember(target);
		const part = source.actual(relationshipsPartFor(target));
		if (!source.has(part)) {
			ribbon.withoutRelationships.add(part);
			continue;
		}
		remember(part);
		for (const image of source.rels(target).values()) {
			if (image.type !== RELATIONSHIP_TYPES.image) continue;
			const name = source.target(target, image);
			if (name) remember(name);
		}
	}
	return ribbon.links.length ? ribbon : undefined;
}

interface ProjectSource {
	readonly ribbon: RibbonSource | undefined;
	readonly project: string | undefined;
	readonly digests: ReadonlyMap<string, Uint8Array>;
	readonly sheets: ReadonlyMap<string, { id: number; digest: Uint8Array; rels?: Uint8Array }>;
}

// A load, a collaborative clone and a save can run in three different bundles.
// The public source map and its typed arrays are mutable, even with a frozen descriptor.
const originals = sharedWeakMap<object, ProjectSource>('xlsx.projectSource.v3');

function original(book: Workbook): ProjectSource | undefined {
	return originals.get(book) ?? (book.source && originals.get(book.source.parts));
}

/** Called on a fresh load or after the merge has selected its source package. */
export function rememberProjectSource(book: Workbook, source: SourceIndex): void {
	const descriptor = book.vba;
	if (!book.source) return;
	const ribbon = ribbonSource(source);
	if (ribbon) book.hasCustomRibbon = true;
	const project = descriptor?.trusted ? descriptor.partName : undefined;
	const sheets = new Map<string, { id: number; digest: Uint8Array; rels?: Uint8Array }>();
	if (descriptor?.macroEnabled && descriptor.macroSheets) {
		for (const sheet of book.sheets) {
			if (sheet.carriedSheet !== 'macro' || !sheet.partName) continue;
			const path = source.actual(sheet.partName);
			const data = source.bytes(path);
			if (!data) continue;
			const rels = source.bytes(relationshipsPartFor(path));
			sheets.set(path, {
				id: sheet.sheetId,
				digest: sha256(data),
				...(rels && { rels: sha256(rels) }),
			});
		}
	}
	if (!project && !sheets.size && !ribbon) return;
	const names = new Set<string>();
	if (project && descriptor) {
		names.add(project);
		for (const name of descriptor.relatedParts) names.add(name);
		const relationships = source.actual(relationshipsPartFor(project));
		if (source.has(relationships)) names.add(relationships);
	}
	const digests = new Map<string, Uint8Array>();
	for (const name of names) {
		const bytes = source.bytes(name);
		if (bytes) digests.set(source.actual(name), sha256(bytes));
	}
	const baseline = { project, digests, sheets, ribbon };
	originals.set(book, baseline);
	originals.set(book.source.parts, baseline);
}

/** A workbook transferred from a loader worker arrives without weak-map state. */
export function attachProjectSource(book: Workbook): void {
	if (
		(!book.vba?.trusted && !book.vba?.macroSheets && !book.hasCustomRibbon) ||
		!book.source ||
		original(book)
	)
		return;
	rememberProjectSource(book, new SourceIndex(book.source.parts));
}

export function copyProjectSource(base: Workbook, copy: Workbook): void {
	const baseline = original(base);
	if (!baseline) return;
	originals.set(copy, baseline);
	if (copy.source) originals.set(copy.source.parts, baseline);
}

// The archive and the inflated map can have separate backing buffers. Write the
// snapshot compared here, including when compression continues asynchronously.
function sealOriginal(
	writer: PackageWriter,
	name: string,
	hash: Uint8Array,
	refuse: () => Error,
): void {
	const bytes = writer.peek(name);
	if (!(bytes instanceof Uint8Array) || !writer.keepsOriginal(name)) throw refuse();
	const copy = new Uint8Array(bytes);
	if (!sameBytes(hash, sha256(copy))) throw refuse();
	writer.replace(name, copy);
}

/** Removing or replacing a project does not authorize losing its ribbon customizations. */
export function requireRibbonSource(book: Workbook, writer: PackageWriter, root: RelationshipSet) {
	const ribbon = original(book)?.ribbon;
	const refuse = () =>
		new Error('The Excel custom ribbon or its images changed. Keep the original workbook.');
	if (!ribbon) {
		if (book.hasCustomRibbon) throw refuse();
		return;
	}
	const links = [...root.entries.values()]
		.filter((rel) => RIBBONS.has(rel.type) && rel.mode !== 'External')
		.map((rel) => JSON.stringify([rel.type, rel.target]));
	if (JSON.stringify(links.sort()) !== JSON.stringify([...ribbon.links].sort())) throw refuse();
	for (const part of ribbon.withoutRelationships)
		if (writer.has(part) || writer.source?.has(part)) throw refuse();
	for (const [name, part] of ribbon.parts) {
		if (writer.source?.contentType(name) !== part.type) throw refuse();
		sealOriginal(writer, name, part.digest, refuse);
	}
}

/** XLM is stored in sheet XML, independent of vbaProject.bin. Snapshot before the
 * writer remaps cell indices. Removing VBA does not authorize replacing XLM. */
export function requireMacroSheetSources(
	book: Workbook,
	writer: PackageWriter,
	carried: ReadonlyMap<string, number>,
): void {
	const baseline = original(book);
	if (!baseline?.sheets.size) return;
	const refuse = () =>
		new Error('The loaded Excel macro sheet changed or lost its binding. Keep the original file.');
	const remaining = new Set(book.sheets.map((sheet) => sheet.sheetId));
	for (const [name, sheet] of baseline.sheets) {
		if (remaining.has(sheet.id) && carried.get(name) !== sheet.id) throw refuse();
	}
	for (const [name, id] of carried) {
		const sheet = baseline.sheets.get(name);
		if (!sheet || sheet.id !== id) throw refuse();
		sealOriginal(writer, name, sheet.digest, refuse);
		const rels = relationshipsPartFor(name);
		const path = writer.source?.actual(rels) ?? rels;
		if (sheet.rels) sealOriginal(writer, path, sheet.rels, refuse);
		else if (writer.has(path)) throw refuse();
	}
}

/** A project edit is a separate save option. Mutating the loaded bytes in place
 * would bypass signature handling, or pair the wrong project with the sheets. */
export function requireProjectSource(book: Workbook, writer: PackageWriter): void {
	const baseline = original(book);
	if (!baseline?.project) return;
	const refuse = () =>
		new Error(
			'The loaded Excel VBA project or its signature changed. Reopen the original workbook.',
		);
	if (!book.vba?.trusted || book.vba.partName !== baseline.project || !book.source) throw refuse();
	for (const [name, hash] of baseline.digests) sealOriginal(writer, name, hash, refuse);
}
