// The loaded package's lookups, apart from the zip reader in `./package`, so that code which only
// reads parts already in memory (the links entry) does not carry the archive code.
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import { partNameKey } from '../../opc/part-names';
import { contentTypeForPart, parseContentTypes, type ContentTypes } from '../../opc/content-types';
import type { ZipArchiveIndex } from '../../opc/zip-archive';
import {
	parseRelationships,
	relationshipsPartFor,
	resolvePartPath,
	type Relationship,
} from '../../opc/relationships';
import { chartPointBudget } from '../../chart/point-limit';
import { DeferredPartMap } from './deferred-parts';
import { normalizeStrictMarkup } from '../../opc/strict-markup';
import { parseXml } from '../../xml/index';
import { decodeXmlPartText } from '../../xml/decode';

const STRICT_SPREADSHEET_NS = 'http://purl.oclc.org/ooxml/spreadsheetml/main';
const STRICT_SPREADSHEET_TAIL = '/ooxml/spreadsheetml/main';

/** The loaded package with cached relationship and content-type lookups. */
export class SourceIndex {
	readonly contentTypes: ContentTypes;
	private readonly relsCache = new Map<string, Map<string, Relationship>>();
	private readonly textCache = new Map<string, string>();
	private readonly lowerNames = new Map<string, string>();
	/** Pays for the blank slots of every chart view of this package. */
	readonly chartPoints = chartPointBudget();

	constructor(
		readonly parts: ReadonlyMap<string, Uint8Array>,
		readonly archive?: ZipArchiveIndex,
	) {
		for (const name of parts.keys()) this.lowerNames.set(partNameKey(name), name);
		this.contentTypes = parseContentTypes(this.text('[Content_Types].xml'));
	}

	/** The stored name of a part; OPC part names compare case-insensitively. */
	actual(partName: string): string {
		return this.parts.has(partName)
			? partName
			: (this.lowerNames.get(partNameKey(partName)) ?? partName);
	}

	has(partName: string): boolean {
		return this.parts.has(this.actual(partName));
	}

	bytes(partName: string): Uint8Array | undefined {
		return this.parts.get(this.actual(partName));
	}

	/** A part's uncompressed size, without inflating a part the loader deferred. */
	byteLength(partName: string): number | undefined {
		const name = this.actual(partName);
		const deferred =
			this.parts instanceof DeferredPartMap ? this.parts.deferredSize(name) : undefined;
		return deferred ?? this.parts.get(name)?.byteLength;
	}

	/** Whether a part is still compressed in the source archive (see {@link DeferredPartMap}). */
	deferred(partName: string): boolean {
		return (
			this.parts instanceof DeferredPartMap &&
			this.parts.deferredSize(this.actual(partName)) !== undefined
		);
	}

	private decode(partName: string): string | undefined {
		const bytes = this.bytes(partName);
		if (!bytes) return undefined;
		const text = decodeXmlPartText(bytes);
		return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
	}

	/** The Strict conformance of the main part, before its reader-facing namespace mapping. */
	get strict(): boolean {
		const part = this.workbookPart();
		const xml = part && this.decode(part);
		return (
			!!xml?.includes(STRICT_SPREADSHEET_TAIL) &&
			parseXml(xml, { label: 'XLSX workbook' }).documentElement.namespaceURI ===
				STRICT_SPREADSHEET_NS
		);
	}

	/** The reader's XML view. Original package bytes remain available for signatures and saves. */
	text(partName: string): string | undefined {
		const cached = this.textCache.get(partName);
		if (cached !== undefined) return cached;
		const source = this.decode(partName);
		if (source === undefined) return undefined;
		const text = /^customXml\//i.test(partName) ? source : normalizeStrictMarkup(source);
		this.textCache.set(partName, text);
		return text;
	}

	contentType(partName: string): string | undefined {
		return contentTypeForPart(this.contentTypes, partName);
	}

	/** Relationships declared by `partName` (`''` for the package root). */
	rels(partName: string): Map<string, Relationship> {
		const relsPart = partName === '' ? '_rels/.rels' : relationshipsPartFor(partName);
		let rels = this.relsCache.get(relsPart);
		if (!rels) {
			rels = parseRelationships(this.text(relsPart));
			this.relsCache.set(relsPart, rels);
		}
		return rels;
	}

	/** The part a relationship points at, or `undefined` for external targets. */
	target(partName: string, rel: Relationship): string | undefined {
		if (rel.mode === 'External') return undefined;
		return this.actual(resolvePartPath(partName === '' ? '/' : partName, rel.target));
	}

	/** The first internal target of a relationship type declared by `partName`. */
	targetOfType(partName: string, type: string): string | undefined {
		for (const rel of this.rels(partName).values())
			if (rel.type === type) return this.target(partName, rel);
		return undefined;
	}

	/** The main workbook part (`xl/workbook.xml` in every Excel-written file). */
	workbookPart(): string | undefined {
		const fromRels = this.targetOfType('', RELATIONSHIP_TYPES.officeDocument);
		if (fromRels && this.has(fromRels)) return fromRels;
		return this.has('xl/workbook.xml') ? 'xl/workbook.xml' : undefined;
	}
}
