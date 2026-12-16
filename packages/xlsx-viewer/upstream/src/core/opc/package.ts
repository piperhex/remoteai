import type JSZip from 'jszip';
import { RELATIONSHIP_TYPES } from './relationship-types';
import { nextRelationshipId, parseRelationships } from './relationships';

const CONTENT_TYPES_PATH = '[Content_Types].xml';
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const EMPTY_TYPES = `${XML_DECLARATION}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"></Types>`;
const EMPTY_RELS = `${XML_DECLARATION}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;

const ATTR_RE_CACHE = new Map<string, RegExp>();

/**
 * Value of attribute `name` on a start tag. The name must follow whitespace or the tag opener, so
 * `Id` never matches inside `rId`, and either quote style is accepted.
 */
function attr(tag: string, name: string): string | undefined {
	let re = ATTR_RE_CACHE.get(name);
	if (!re) {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		re = new RegExp(`(?<=[\\s<])${escaped}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`);
		ATTR_RE_CACHE.set(name, re);
	}
	const match = re.exec(tag);
	return match ? (match[1] ?? match[2]) : undefined;
}

/**
 * Every `<Override>` or `<Relationship>` element in a part, whether self-closing or written as an
 * empty open and close pair (`<Override ...></Override>`, valid XML that some tools write; neither
 * element has children). Each match starts with the element's start tag, so {@link attr} reads
 * its attributes, and is the whole element, so removing it leaves no stray close tag.
 */
const OVERRIDE_ELEMENT = /<Override\b[^>]*?(?:\/>|>\s*<\/Override>)/g;
const RELATIONSHIP_ELEMENT = /<Relationship\b[^>]*?(?:\/>|>\s*<\/Relationship>)/g;

/**
 * Adds an `<Override>` for `partName` to `[Content_Types].xml` unless one exists. Plain string
 * surgery, so the rest of the part stays byte-identical.
 */
export async function ensureContentTypeOverride(
	zip: JSZip,
	partName: string,
	contentType: string,
): Promise<void> {
	const xml = (await zip.file(CONTENT_TYPES_PATH)?.async('string')) ?? EMPTY_TYPES;
	const target = `/${partName}`;
	for (const tag of xml.match(OVERRIDE_ELEMENT) ?? []) if (attr(tag, 'PartName') === target) return;
	const insertion = `<Override PartName="${target}" ContentType="${contentType}"/>`;
	zip.file(CONTENT_TYPES_PATH, xml.replace('</Types>', `${insertion}</Types>`));
}

/**
 * Removes the `<Override>` for `partName` from `[Content_Types].xml`, if there is one. Plain string
 * surgery like {@link ensureContentTypeOverride}, so the rest of the part stays byte-identical.
 */
export async function removeContentTypeOverride(zip: JSZip, partName: string): Promise<void> {
	const xml = await zip.file(CONTENT_TYPES_PATH)?.async('string');
	if (!xml) return;
	const target = `/${partName}`;
	const tag = (xml.match(OVERRIDE_ELEMENT) ?? []).find(
		(candidate) => attr(candidate, 'PartName') === target,
	);
	if (tag) zip.file(CONTENT_TYPES_PATH, xml.replace(tag, ''));
}

/**
 * Returns the id of the relationship of `type` to `target` in the `.rels` part at `relsPath`,
 * creating the relationship (and the part) when it does not exist. Existing XML is left intact.
 */
export async function ensureRelationship(
	zip: JSZip,
	relsPath: string,
	type: string,
	target: string,
): Promise<string> {
	const xml = (await zip.file(relsPath)?.async('string')) ?? EMPTY_RELS;
	const used = new Set<string>();
	for (const tag of xml.match(RELATIONSHIP_ELEMENT) ?? []) {
		const id = attr(tag, 'Id');
		if (id) used.add(id);
		if (id && attr(tag, 'Type') === type && attr(tag, 'Target') === target) return id;
	}
	// Ids are numbered after the highest existing rIdN, not the first gap, so a removed
	// relationship's id is never reused within the same save.
	const highest = Math.max(
		0,
		...[...used].map((id) => Number(id.replace(/^rId/, ''))).filter(Number.isFinite),
	);
	let id = `rId${highest + 1}`;
	if (used.has(id)) id = nextRelationshipId(used);
	const insertion = `<Relationship Id="${id}" Type="${type}" Target="${target}"/>`;
	zip.file(relsPath, xml.replace('</Relationships>', `${insertion}</Relationships>`));
	return id;
}

/** The package-level relationship to the main document part (`_rels/.rels`), if present. */
export async function findOfficeDocumentPart(zip: JSZip): Promise<string | undefined> {
	const relationships = parseRelationships(await zip.file('_rels/.rels')?.async('string'));
	for (const relationship of relationships.values()) {
		if (
			relationship.mode === 'Internal' &&
			(relationship.type === RELATIONSHIP_TYPES.officeDocument ||
				relationship.type ===
					'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument')
		)
			return relationship.target;
	}
	return undefined;
}
