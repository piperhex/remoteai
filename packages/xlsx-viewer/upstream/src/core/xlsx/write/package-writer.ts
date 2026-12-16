import { keepCompressedMedia } from '../../opc/zip-save';
import { partNameKey } from '../../opc/part-names';
import { relativePartTarget } from '../../opc/clone-part-graph';
import { ownsRelationshipTarget } from '../../opc/part-ownership';
import { buildXml, elements, parseXml } from '../../xml/index';
import type JSZip from 'jszip';
import {
	buildContentTypesXml,
	buildRelationshipsXml,
	relationshipsPartFor,
	CompressedPartMemo,
	writeZipIncrementalSync,
	type RelationshipInput,
} from '../../opc/index';
import { CONTENT_TYPES, type SourceIndex } from '../read/package';

/** Content types by extension for binary parts that may lack a source declaration. */
const EXTENSION_TYPES: Record<string, string> = {
	png: 'image/png',
	jpeg: 'image/jpeg',
	jpg: 'image/jpeg',
	gif: 'image/gif',
	bmp: 'image/bmp',
	tif: 'image/tiff',
	tiff: 'image/tiff',
	emf: 'image/x-emf',
	wmf: 'image/x-wmf',
	svg: 'image/svg+xml',
	webp: 'image/webp',
	bin: CONTENT_TYPES.printerSettings,
	vml: CONTENT_TYPES.vml,
	xml: CONTENT_TYPES.xml,
	rels: CONTENT_TYPES.rels,
};

/** The type of a real extension; a name like `constructor` has none. */
const extensionType = (ext: string): string | undefined =>
	Object.hasOwn(EXTENSION_TYPES, ext) ? EXTENSION_TYPES[ext] : undefined;

/** Relationships of one part, with id allocation that never reuses a kept id. */
export class RelationshipSet {
	readonly entries = new Map<string, RelationshipInput>();

	keep(id: string, rel: RelationshipInput): void {
		this.entries.set(id, rel);
	}

	add(type: string, target: string, external = false): string {
		let n = this.entries.size + 1;
		while (this.entries.has(`rId${n}`)) n++;
		const id = `rId${n}`;
		this.entries.set(id, { type, target, mode: external ? 'External' : 'Internal' });
		return id;
	}

	/** The id of an existing relationship of `type` to `target`, or a new one. */
	ensure(type: string, target: string): string {
		for (const [id, rel] of this.entries) if (rel.type === type && rel.target === target) return id;
		return this.add(type, target);
	}
}

/** Collects the output parts, their content types and relationships, then zips them. */
/** Stands for a carried part still compressed in the source archive (see `SourceIndex.deferred`). */
const NOT_INFLATED = new Uint8Array(0);

export class PackageWriter {
	/** The InkML writer, loaded by the save when the workbook holds ink. */
	inkml?: typeof import('#inkml-runtime');
	/**
	 * The drawing that keeps each source ink part (`inkPartOwners`); any other drawing naming the part
	 * (a copy) gets a part of its own.
	 */
	inkOwners = new Map<string, object>();
	private readonly embeddedOwners = new Set<string>();
	/** Each object owns its package. The preview image may still be shared. */
	embeddedPart(name: string, mime: string): string {
		const bytes = this.source?.bytes(name);
		if (!bytes?.length) throw new Error(`Missing embedded document ${name}.`);
		const key = partNameKey(name);
		if (!this.embeddedOwners.has(key) && (!this.has(name) || this.keepsOriginal(name))) {
			this.embeddedOwners.add(key);
			if (!this.has(name)) this.add(name, bytes, mime);
			return name;
		}
		const ext = /\.[a-z0-9]+$/i.exec(name)?.[0] ?? '.bin';
		const part = this.uniqueName(
			(n) => `xl/embeddings/oleObject${n}${ext}`,
			new Set(this.source?.parts.keys()),
		);
		this.add(part, bytes, mime);
		return part;
	}
	private readonly parts = new Map<string, Uint8Array | string>();
	private readonly storedNames = new Map<string, string>();
	private readonly types = new Map<string, string>();
	/** Output parts still holding the source bytes of a carried part (output name to source name). */
	private readonly verbatim = new Map<string, string>();
	/** Steps that finish the zipped package (chart pictures stored through the shared allocator). */
	private readonly finishers: ((zip: JSZip) => Promise<unknown>)[] = [];

	/** Compressed parts of the earlier saves of this document, reused for the parts that did not change. */
	compressedParts?: CompressedPartMemo;

	constructor(readonly source: SourceIndex | undefined) {}

	has(partName: string): boolean {
		return this.parts.has(partName);
	}

	/** The content written so far for a part, if any. */
	peek(partName: string): Uint8Array | string | undefined {
		const data = this.parts.get(partName);
		if (data !== NOT_INFLATED) return data;
		// A carried part the loader left compressed is inflated only when something reads it.
		const source = this.verbatim.get(partName);
		return source === undefined ? undefined : this.source?.bytes(source);
	}

	add(partName: string, data: Uint8Array | string, contentType?: string): void {
		const key = partNameKey(partName);
		const stored = this.storedNames.get(key);
		if (stored && stored !== partName)
			throw new Error(`Conflicting Excel part names: ${stored} and ${partName}.`);
		this.storedNames.set(key, partName);
		this.verbatim.delete(partName);
		this.parts.set(partName, data);
		const type = contentType ?? this.source?.contentType(partName);
		if (type) this.types.set(partName, type);
	}

	/** Writes the relationships of `partName` (nothing when the set is empty). */
	rels(partName: string, set: RelationshipSet): void {
		if (!set.entries.size) return;
		this.add(
			relationshipsPartFor(partName),
			buildRelationshipsXml(set.entries),
			CONTENT_TYPES.rels,
		);
	}

	/** The first `pattern(n)` (n = 1, 2, ...) not yet written and not reserved. */
	uniqueName(pattern: (n: number) => string, reserved?: ReadonlySet<string>): string {
		for (let n = 1; ; n++) {
			const name = pattern(n);
			if (
				!this.storedNames.has(partNameKey(name)) &&
				!reserved?.has(name) &&
				!reserved?.has(this.source?.actual(name) ?? name)
			)
				return name;
		}
	}

	/** Copy a dependency graph without consuming call stack on long chains. Only change
	 * relationship XML if a copied part needs to point at a different relative location. */
	carry(partName: string, as = partName): void {
		const source = this.source;
		if (!source || this.parts.has(as)) return;
		const pending = [{ from: partName, to: as }];
		const copies = new Map([[partName, as]]);
		for (const { from, to } of pending) {
			if (this.parts.has(to) || !source.has(from)) continue;
			const bytes = source.deferred(from) ? NOT_INFLATED : source.bytes(from);
			if (!bytes) continue;
			this.add(to, bytes, source.contentType(from));
			this.verbatim.set(to, from);
			const relsPart = source.actual(relationshipsPartFor(from));
			const relsBytes = source.bytes(relsPart);
			if (!relsBytes) continue;
			const output = from === to ? relsPart : relationshipsPartFor(to);
			const updates = new Map<string, string>();
			for (const rel of source.rels(from).values()) {
				const target = source.target(from, rel);
				if (!target) continue;
				let destination = from === to ? target : copies.get(target);
				// A control's binary persistence belongs to that instance. Images can be shared.
				if (
					!destination &&
					rel.type.endsWith('/activeXControlBinary') &&
					ownsRelationshipTarget(from, rel)
				) {
					if (!source.has(target)) throw new Error('Cannot copy a control with missing storage.');
					destination = this.uniqueName(
						(n) => `xl/activeX/activeX${n}.bin`,
						new Set([...source.parts.keys(), ...copies.values()]),
					);
					copies.set(target, destination);
				}
				destination ??= target;
				if (source.target(to, rel) !== destination)
					updates.set(rel.id, relativePartTarget(to, destination));
				if (!this.parts.has(destination)) pending.push({ from: target, to: destination });
			}
			if (updates.size) {
				const doc = parseXml(source.text(relsPart)!);
				for (const node of elements(doc.documentElement)) {
					const target = updates.get(node.getAttribute('Id') ?? '');
					if (node.localName === 'Relationship' && target) node.setAttribute('Target', target);
				}
				this.add(output, buildXml(doc), CONTENT_TYPES.rels);
			} else {
				this.add(output, relsBytes, CONTENT_TYPES.rels);
				this.verbatim.set(output, relsPart);
			}
		}
	}

	/** Carried parts written byte for byte so far, as [output name, source name] pairs. */
	carriedParts(): [output: string, source: string][] {
		return [...this.verbatim];
	}

	/** True for an original part still in place, including a deferred compressed entry. */
	keepsOriginal(partName: string): boolean {
		return this.verbatim.get(partName) === partName;
	}

	/** Replaces a part's content, keeping its content type. */
	replace(partName: string, data: Uint8Array | string): void {
		if (!this.parts.has(partName)) return;
		this.verbatim.delete(partName);
		this.parts.set(partName, data);
	}

	/** Runs `step` on the zipped package before it is generated, after every part is in it. */
	finish(step: (zip: JSZip) => Promise<unknown>): void {
		this.finishers.push(step);
	}

	private contentTypesXml(): string {
		const defaults = new Map<string, string>([
			['rels', CONTENT_TYPES.rels],
			['xml', CONTENT_TYPES.xml],
		]);
		const overrides = new Map<string, string>();
		const sourceDefaults = this.source?.contentTypes.defaults;
		for (const name of [...this.parts.keys()].sort()) {
			if (name === '[Content_Types].xml') continue;
			const ext = name.split('.').pop()?.toLowerCase() ?? '';
			const type =
				this.types.get(name) ??
				sourceDefaults?.get(ext) ??
				extensionType(ext) ??
				'application/octet-stream';
			if (
				!defaults.has(ext) &&
				ext !== 'xml' &&
				(sourceDefaults?.get(ext) === type || extensionType(ext) === type)
			) {
				defaults.set(ext, type);
				continue;
			}
			if (defaults.get(ext) !== type) overrides.set(`/${name}`, type);
		}
		return buildContentTypesXml({ defaults, overrides });
	}

	async build(): Promise<Uint8Array> {
		if (this.finishers.length > 0) {
			return this.buildWithJsZip();
		}
		return this.buildFast();
	}

	private buildFast(): Uint8Array {
		const contentTypes = this.contentTypesXml();
		const names = [...this.parts.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
		const base = this.source?.archive ?? null;
		const updates = new Map<string, Uint8Array | string>();
		let deletes: Set<string> | undefined;

		if (base) {
			deletes = new Set<string>();
			for (let i = 0; i < base.order.length; i++) {
				const name = base.order[i]!;
				if (name === '[Content_Types].xml') {
					updates.set(name, contentTypes);
					continue;
				}
				if (!this.parts.has(name)) {
					deletes.add(name);
					continue;
				}
				const entry = base.entries.get(name);
				if (entry && !entry.directory && this.verbatim.get(name) === name) {
					// Untouched carried entry: copy raw compressed bytes and CRC-32 verbatim.
					continue;
				}
				updates.set(name, this.peek(name) ?? '');
			}
			if (!base.entries.has('[Content_Types].xml')) {
				updates.set('[Content_Types].xml', contentTypes);
			}
			for (let i = 0; i < names.length; i++) {
				const name = names[i]!;
				if (!base.entries.has(name)) {
					updates.set(name, this.peek(name) ?? '');
				}
			}
			return writeZipIncrementalSync(base, updates, deletes, {
				level: 3,
				...(this.compressedParts ? { compressedParts: this.compressedParts } : {}),
			});
		}

		updates.set('[Content_Types].xml', contentTypes);
		for (let i = 0; i < names.length; i++) {
			const name = names[i]!;
			updates.set(name, this.peek(name) ?? '');
		}
		return writeZipIncrementalSync(null, updates, undefined, {
			level: 3,
			...(this.compressedParts ? { compressedParts: this.compressedParts } : {}),
		});
	}

	private async buildWithJsZip(): Promise<Uint8Array> {
		const { default: JSZip } = await import('jszip');
		const zip = new JSZip();
		const date = new Date(Date.UTC(1980, 0, 1));
		const options = { date, createFolders: false } as const;
		zip.file('[Content_Types].xml', this.contentTypesXml(), options);
		const names = [...this.parts.keys()].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
		for (const name of names) zip.file(name, this.peek(name) ?? '', options);
		for (const step of this.finishers) await step(zip);
		keepCompressedMedia(zip);
		return zip.generateAsync({
			type: 'uint8array',
			compression: 'DEFLATE',
			compressionOptions: { level: 6 },
		});
	}
}

const rank = (name: string): number =>
	name === '_rels/.rels'
		? 0
		: name.startsWith('docProps/')
			? 1
			: name === 'xl/workbook.xml'
				? 2
				: 3;
