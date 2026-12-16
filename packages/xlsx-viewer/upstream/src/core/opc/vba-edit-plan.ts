/**
 * The pieces a VBA package edit is planned with: its result and notice types, its error, and the
 * builder that collects the items to write and remove. See `vba-edit.ts`.
 */
import { type ContentTypes } from './content-types';
import {
	buildRelationshipsXml,
	parseRelationshipsPart,
	isRelationshipsItem,
	relationshipsPartFor,
	resolvePartPath,
	type Relationship,
	type RelationshipInput,
} from './relationships';
import { partNameKey } from './part-names';
import type { PackageNameIndex, VbaPackageReader } from './vba-part';

/** What an edit changed that the user should be told. */
export type VbaEditNoticeCode =
	| 'project-added'
	| 'project-replaced'
	| 'project-removed'
	| 'signatures-removed'
	| 'package-signatures-removed'
	| 'made-macro-enabled'
	| 'made-macro-free'
	| 'unreferenced-project-removed'
	| 'kept-macro-enabled-add-in'
	| 'kept-macro-enabled-macro-sheets'
	| 'word-vba-data-reset'
	| 'main-part-restored';

export interface VbaEditNotice {
	readonly code: VbaEditNoticeCode;
	/** The code as a product diagnostic or save warning reports it (`VBA_SIGNATURES_REMOVED`). */
	readonly diagnostic: string;
	/** `warning` for what the user may not expect (signatures removed), else `info`. */
	readonly severity: 'info' | 'warning';
	readonly message: string;
}

/** Items to write (XML as text) and to remove, applied in that order by the caller. */
export interface VbaPackageEdit {
	readonly writes: ReadonlyMap<string, Uint8Array | string>;
	readonly removes: ReadonlySet<string>;
	readonly notices: readonly VbaEditNotice[];
	/** The main content type after the edit; absent when the package has no Office main part. */
	readonly mainContentType?: string;
	/** The file extension (no dot) the edited package should carry, when the main type gives one. */
	readonly extension?: string;
}

export type VbaPackageErrorCode =
	| 'not-office-package'
	| 'project-too-large'
	| 'untrusted-macro-sheets';

export class VbaPackageError extends Error {
	override readonly name = 'VbaPackageError';
	constructor(
		readonly code: VbaPackageErrorCode,
		message: string,
	) {
		super(message);
	}
}

export interface VbaEditLimits {
	/** Largest project accepted, in bytes (default 64 MiB); it also bounds `wordVbaData`. */
	maxProjectBytes?: number;
}

export interface VbaEditOptions extends VbaEditLimits {
	/**
	 * Word only: the VBA Supplemental Data part (`vbaData.xml`) that describes the new project's
	 * event bindings, written as given. Without it, adding writes an empty `wne:vbaSuppData` root and
	 * replacing resets the existing part to one, since it described the old project; pass the
	 * original part to keep it. Ignored for the other products and for a removal.
	 */
	wordVbaData?: Uint8Array | string;
	/**
	 * The main part the product loaded, when it may differ from the package's (see
	 * `inspectVbaPackage`): the edit makes it the package's one main part, so the saved package
	 * names the part that was loaded and edited.
	 */
	mainPart?: string;
}

export const DEFAULT_MAX_PROJECT_BYTES = 64 * 1024 * 1024;
export const CONTENT_TYPES_ITEM = '[Content_Types].xml';
export const EMPTY_VBA_DATA =
	'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<wne:vbaSuppData xmlns:wne="http://schemas.microsoft.com/office/word/2006/wordml"/>';

const NOTICES: Record<VbaEditNoticeCode, string> = {
	'project-added': 'A VBA project was added; the file is saved as macro-enabled.',
	'project-replaced': 'The VBA project was replaced.',
	'project-removed': 'The VBA project was removed.',
	'signatures-removed': 'The VBA project changed, so its digital signatures were removed.',
	'package-signatures-removed':
		'Changing VBA invalidated the document signatures. Keep the signed original.',
	'made-macro-enabled': 'The file type was changed to its macro-enabled form.',
	'made-macro-free': 'The file type was changed to its form without macros.',
	'unreferenced-project-removed':
		'A VBA project the document did not refer to was removed; it was never trusted to run.',
	'kept-macro-enabled-add-in': 'An add-in is always macro-enabled, so its file type was kept.',
	'kept-macro-enabled-macro-sheets':
		'The workbook still has Excel 4.0 macro sheets, so it stays macro-enabled.',
	'word-vba-data-reset':
		"The project's Word event bindings (vbaData.xml) described the old project, so they were cleared.",
	'main-part-restored':
		'The file named another main part than the one opened; it now names the part that was opened and saved.',
};

export const folderOf = (item: string): string => item.slice(0, item.lastIndexOf('/') + 1);

/** Relative target of `item` from the folder of `source` (both in the same or a sub folder). */
export const targetFrom = (source: string, item: string): string => {
	const folder = folderOf(source);
	return item.startsWith(folder) ? item.slice(folder.length) : `/${item}`;
};

export class PlanBuilder {
	readonly writes = new Map<string, Uint8Array | string>();
	readonly removes = new Set<string>();
	readonly notices: VbaEditNotice[] = [];
	/** Whether `[Content_Types].xml` must be rewritten. */
	typesChanged = false;
	constructor(
		readonly reader: VbaPackageReader,
		readonly index: PackageNameIndex,
		readonly types: ContentTypes,
	) {}
	notice(code: VbaEditNoticeCode): void {
		if (!this.notices.some((notice) => notice.code === code))
			this.notices.push({
				code,
				diagnostic: `VBA_${code.toUpperCase().replaceAll('-', '_')}`,
				severity: code.endsWith('signatures-removed') ? 'warning' : 'info',
				message: NOTICES[code],
			});
	}
	/** Override part names by part-name key, built once so each change costs O(1). */
	#overrides: Map<string, string[]> | undefined;
	#overrideNames(): Map<string, string[]> {
		if (!this.#overrides) {
			this.#overrides = new Map();
			for (const name of this.types.overrides.keys()) this.#indexOverride(name);
		}
		return this.#overrides;
	}
	#indexOverride(name: string): void {
		const key = partNameKey(name);
		const names = this.#overrides!.get(key);
		if (names) names.push(name);
		else this.#overrides!.set(key, [name]);
	}
	#dropOverride(item: string): void {
		const index = this.#overrideNames();
		const key = partNameKey(item);
		for (const name of index.get(key) ?? []) {
			this.types.overrides.delete(name);
			this.typesChanged = true;
		}
		index.delete(key);
	}
	setType(item: string, contentType: string): void {
		if (this.types.overrides.get(`/${item}`) === contentType) return;
		this.#dropOverride(item);
		this.types.overrides.set(`/${item}`, contentType);
		this.#indexOverride(`/${item}`);
		this.typesChanged = true;
	}
	/** Removes an item, its overrides and its relationships part. */
	remove(item: string): void {
		if (isRelationshipsItem(item) || partNameKey(item) === '[content_types].xml')
			throw new Error(`Cannot remove package metadata as a VBA part: ${item}.`);
		if (this.writes.has(item)) throw new Error(`Conflicting VBA edits to ${item}.`);
		this.removes.add(item);
		this.#dropOverride(item);
		const rels = this.index.find(relationshipsPartFor(item));
		if (rels) this.removes.add(rels);
	}
	/**
	 * Rewrites the relationships of `part`, dropping those `drop` accepts (given the relationship
	 * and its resolved target) and adding `add`. An unchanged part is left as it is.
	 */
	async relink(
		part: string,
		drop: (relationship: Relationship, target: string) => boolean,
		add: RelationshipInput[] = [],
	): Promise<void> {
		const relsItem = this.index.find(relationshipsPartFor(part)) ?? relationshipsPartFor(part);
		const kept = new Map<string, RelationshipInput>();
		let changed = add.length > 0;
		// An earlier step of the plan may have rewritten or removed the part already.
		const written = this.writes.get(relsItem);
		const xml =
			written !== undefined
				? typeof written === 'string'
					? written
					: new TextDecoder().decode(written)
				: this.removes.has(relsItem)
					? undefined
					: await this.reader.text(relsItem);
		for (const relationship of xml === undefined ? [] : parseRelationshipsPart(xml)) {
			const target =
				relationship.mode === 'Internal' ? resolvePartPath(part, relationship.target) : '';
			if (drop(relationship, target)) changed = true;
			else kept.set(relationship.id, relationship);
		}
		if (!changed) return;
		let next = 1;
		for (const relationship of add) {
			while (kept.has(`rId${next}`)) next++;
			kept.set(`rId${next}`, relationship);
		}
		if (kept.size) {
			this.removes.delete(relsItem);
			this.writes.set(relsItem, buildRelationshipsXml(kept));
		} else if (this.index.find(relsItem)) this.removes.add(relsItem);
	}
	/** Do not reuse a removed project name. Its old relationships may still refer to it. */
	freeName(folder: string, stem: string, extension: string): string {
		for (let n = 0; ; n++) {
			const name = `${folder}${stem}${n || ''}.${extension}`;
			const existing = this.index.find(name);
			if (!existing && !this.index.find(relationshipsPartFor(name)) && !this.writes.has(name))
				return name;
		}
	}
}
