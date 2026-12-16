import { NS, parseXml } from '../xml/index';
import { relationshipsPartFor, nextRelationshipId } from '../opc/relationships';
import { relativePartTarget } from '../opc/clone-part-graph';
import { readEmbeddableOfficePackage } from '../opc/embeddable-office-package';
import { preservedOfficeExtension } from '../opc/vba-edit-apply';
import { RELATIONSHIP_TYPES } from '../opc/relationship-types';
import { VisioPackage } from './package';
import { decodePath, fail, type VisioPackageLimits } from './package-common';
import { related, visioXml } from './parts';
import { attribute, children, yes } from './sheet';
import { chartObjectTarget } from './edit-chart-object-target';
import { openEditablePackage, writeEditedPackage } from './edit-package';
import { serializeEditedXml } from './edit-text';
import { cloneRoot, foreignFrameShape } from './edit-picture';
import { assertShapeIdUnreferenced } from './edit-shape-references';
import type {
	VisioObjectEdit,
	VisioChartObjectInsertEdit,
	VisioDocumentObjectInsertEdit,
	VisioChartObjectReplaceEdit,
} from './edit-chart-object-commands';
import type { EditVsdxResult } from './edit';

const EMF_TYPE = 'image/x-emf';
/** ForeignData ObjectType of an embedded OLE object Visio draws from a cached preview. */
const OBJECT_TYPE = '33280';

/** Everything one transaction reads and writes; parts are staged here and committed once. */
interface Staged {
	pkg: VisioPackage;
	parts: Map<string, Uint8Array>;
	dirty: Map<string, Element>;
	added: Map<string, Uint8Array>;
	types: Element;
	taken: Set<string>;
}

const lower = (name: string) => decodePath(name).toLowerCase();

/**
 * The first `<stem><n><extension>` that no part already uses, counting up from `start`; a zero
 * suffix is written as none (`Microsoft_Excel_Worksheet.xlsx`, then `...1.xlsx`).
 */
function freeName(
	taken: ReadonlySet<string>,
	directory: string,
	stem: string,
	ext: string,
	start = 0,
): string {
	for (let n = start; ; n++) {
		const name = `${directory}${stem}${n || ''}`;
		if (![...taken].some((part) => part.startsWith(`${name.toLowerCase()}.`)))
			return `${name}.${ext}`;
	}
}

/** Declare `extension` as `contentType`: a Default, or an Override when it already means another type. */
function declareType(types: Element, extension: string, contentType: string, partName: string) {
	const defaults = Array.from(types.getElementsByTagNameNS(types.namespaceURI, 'Default'));
	const declared = defaults.find(
		(node) => node.getAttribute('Extension')?.toLowerCase() === extension,
	);
	if (declared?.getAttribute('ContentType') === contentType) return;
	const entry = types.ownerDocument!.createElementNS(
		types.namespaceURI,
		declared ? 'Override' : 'Default',
	);
	if (declared) entry.setAttribute('PartName', `/${partName}`);
	else entry.setAttribute('Extension', extension);
	entry.setAttribute('ContentType', contentType);
	// Defaults precede overrides in native packages.
	types.insertBefore(entry, declared ? null : (types.firstElementChild ?? null));
}

async function stage(pkg: VisioPackage, parts: Map<string, Uint8Array>): Promise<Staged> {
	const types = cloneRoot(await pkg.readXml('[Content_Types].xml', 'Types'));
	const taken = new Set([...parts.keys()].map(lower));
	for (const node of Array.from(types.getElementsByTagNameNS(types.namespaceURI, 'Override'))) {
		const name = node.getAttribute('PartName');
		if (name?.startsWith('/')) taken.add(lower(name.slice(1)));
	}
	return { pkg, parts, dirty: new Map(), added: new Map(), types, taken };
}

function appendRelationship(rels: Element, type: string, target: string): string {
	const ids = new Set(
		Array.from(
			rels.getElementsByTagNameNS(rels.namespaceURI, 'Relationship'),
			(node) => node.getAttribute('Id') ?? '',
		),
	);
	const id = nextRelationshipId(ids);
	const relationship = rels.ownerDocument!.createElementNS(rels.namespaceURI, 'Relationship');
	relationship.setAttribute('Id', id);
	relationship.setAttribute('Type', type);
	relationship.setAttribute('Target', target);
	rels.appendChild(relationship);
	return id;
}

/** The preview belongs to the object part, independently of the page's other pictures. */
function stagePreview(
	staged: Staged,
	objectPart: string,
	preview: Uint8Array,
	existing: Element | undefined,
	extension: 'png' | 'emf' = 'emf',
	replaceId?: string,
): void {
	const relsPart = relationshipsPartFor(objectPart);
	const rels = existing ?? parseXml(`<Relationships xmlns="${NS.rels}"/>`).documentElement;
	const media = freeName(staged.taken, 'visio/media/', 'image', extension, 1);
	staged.taken.add(media.toLowerCase());
	const target = relativePartTarget(objectPart, media);
	if (replaceId) {
		const image = Array.from(rels.getElementsByTagNameNS(rels.namespaceURI, 'Relationship')).find(
			(node) => node.getAttribute('Id') === replaceId,
		);
		if (!image) fail('INVALID_EDIT', 'The chart preview relationship has changed.');
		image.setAttribute('Target', target);
	} else appendRelationship(rels, RELATIONSHIP_TYPES.image, target);
	declareType(staged.types, extension, extension === 'emf' ? EMF_TYPE : 'image/png', media);
	staged.dirty.set(relsPart, rels);
	staged.added.set(media, preview);
}

async function insert(
	pkg: VisioPackage,
	parts: Map<string, Uint8Array>,
	pages: ReadonlyMap<string, string>,
	edit: VisioChartObjectInsertEdit | VisioDocumentObjectInsertEdit,
	check: () => void,
): Promise<{ staged: Staged; pagePart: string }> {
	const pagePart = pages.get(edit.pageId);
	if (!pagePart) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
	await assertShapeIdUnreferenced(pkg, edit.pageId, edit.shapeId, check);
	const staged = await stage(pkg, parts);
	const root = cloneRoot(await visioXml(pkg, pagePart!, 'PageContents'));
	const document = await visioXml(pkg, (await related(pkg, '', 'document'))!, 'VisioDocument');
	const pageRels = relationshipsPartFor(pagePart!);
	const rels = parts.has(pageRels)
		? cloneRoot(await pkg.readXml(pageRels, 'Relationships'))
		: parseXml(`<Relationships xmlns="${NS.rels}"/>`).documentElement;
	const icon = edit.type === 'insert-document-object';
	const bytes = icon ? edit.document : edit.workbook;
	const format = await readEmbeddableOfficePackage(
		bytes,
		icon ? (edit.name.split('.').pop() ?? '') : 'xlsx',
	);
	const stem = icon
		? edit.name
				.replace(/\.[^.]+$/u, '')
				.replace(/[^A-Za-z0-9_-]+/gu, '_')
				.slice(0, 96) || 'Object'
		: 'Microsoft_Excel_Worksheet';
	const objectPart = freeName(staged.taken, 'visio/embeddings/', stem, format.extension);
	staged.taken.add(lower(objectPart));
	const relId = appendRelationship(
		rels,
		RELATIONSHIP_TYPES.package,
		relativePartTarget(pagePart!, objectPart),
	);
	foreignFrameShape(root, document, edit, relId, {
		ForeignType: 'Object',
		ObjectType: OBJECT_TYPE,
		ShowAsIcon: icon ? '1' : '0',
		ObjectWidth: String(edit.width),
		ObjectHeight: String(edit.height),
	});
	declareType(staged.types, format.extension, format.mime, objectPart);
	staged.dirty.set(pagePart!, root);
	staged.dirty.set(pageRels, rels);
	staged.added.set(objectPart, bytes);
	if (edit.preview) stagePreview(staged, objectPart, edit.preview, undefined, icon ? 'png' : 'emf');
	return { staged, pagePart: pagePart! };
}

/** The Foreign Object shape `shapeId` on the page, its embedded workbook part and preview part. */
async function locate(
	pkg: VisioPackage,
	pages: ReadonlyMap<string, string>,
	edit: VisioChartObjectReplaceEdit,
): Promise<{ pagePart: string; workbookPart: string }> {
	const pagePart = pages.get(edit.pageId);
	if (!pagePart) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
	const root = await visioXml(pkg, pagePart!, 'PageContents');
	const shapes = Array.from(root.getElementsByTagNameNS(root.namespaceURI, 'Shape')).filter(
		(node) => node.getAttribute('ID') === edit.shapeId,
	);
	const shape = shapes.length === 1 ? shapes[0] : undefined;
	const foreign = children(shape, 'ForeignData');
	const data = foreign.length === 1 ? foreign[0] : undefined;
	const refs = children(data, 'Rel');
	const id = refs.length === 1 ? refs[0]?.getAttributeNS(NS.r, 'id') : undefined;
	if (
		!shape ||
		attribute(shape, 'Type') !== 'Foreign' ||
		attribute(data, 'ForeignType') !== 'Object' ||
		yes(attribute(data, 'ShowAsIcon')) ||
		!id
	)
		fail('EDIT_TARGET_NOT_FOUND', 'The shape is not an embedded chart object.');
	const uses = Array.from(root.getElementsByTagNameNS('*', '*')).filter(
		(node) => node.getAttributeNS(NS.r, 'id') === id,
	);
	if (uses.length !== 1)
		fail('INVALID_EDIT', 'This chart relationship is shared by multiple shapes.');
	const rel = (await pkg.relationships(pagePart!)).get(id!);
	if (!rel || rel.mode !== 'Internal' || rel.type !== RELATIONSHIP_TYPES.package)
		fail('EDIT_TARGET_NOT_FOUND', 'The shape does not embed a package.');
	return { pagePart: pagePart!, workbookPart: rel.target };
}

async function replace(
	pkg: VisioPackage,
	parts: Map<string, Uint8Array>,
	pages: ReadonlyMap<string, string>,
	edit: VisioChartObjectReplaceEdit,
): Promise<{ staged: Staged; pagePart: string }> {
	const { pagePart, workbookPart } = await locate(pkg, pages, edit);
	const { previewPart, replaceId } = await chartObjectTarget(pkg, parts, pagePart, workbookPart);
	const previous = parts.get(workbookPart);
	if (!previous || (await preservedOfficeExtension(previous, edit.workbook)) !== 'xlsx')
		return fail('INVALID_EDIT', 'Only an embedded Excel chart workbook can be replaced.');
	const staged = await stage(pkg, parts);
	staged.added.set(workbookPart, edit.workbook);
	if (edit.preview) {
		if (previewPart) staged.added.set(previewPart, edit.preview);
		else {
			const relsPart = relationshipsPartFor(workbookPart);
			const existing = parts.has(relsPart)
				? cloneRoot(await pkg.readXml(relsPart, 'Relationships'))
				: undefined;
			stagePreview(staged, workbookPart, edit.preview, existing, 'emf', replaceId);
		}
	}
	return { staged, pagePart };
}

/** Stage an embedded file or chart as a single undoable drawing edit. */
export async function editVsdxObject(
	pkg: VisioPackage,
	parts: Map<string, Uint8Array>,
	pages: ReadonlyMap<string, string>,
	edit: VisioObjectEdit,
	limits: VisioPackageLimits,
	maxOutput: number,
	deadline: number,
	check: () => void,
): Promise<EditVsdxResult> {
	const { staged, pagePart } =
		edit.type === 'replace-chart-object'
			? await replace(pkg, parts, pages, edit)
			: await insert(pkg, parts, pages, edit, check);
	staged.dirty.set('[Content_Types].xml', staged.types);
	if (
		new Set([...parts.keys(), ...staged.dirty.keys(), ...staged.added.keys()]).size >
		limits.maxEntries
	)
		fail('LIMIT_ENTRIES', 'Object insertion exceeds the package entry limit.');
	let total = [...parts.values()].reduce((sum, bytes) => sum + bytes.length, 0);
	for (const [name, bytes] of staged.added) {
		if (bytes.length > limits.maxEntryBytes)
			fail('LIMIT_ENTRY', 'The object exceeds the drawing part size limit.');
		total += bytes.length - (parts.get(name)?.length ?? 0);
	}
	let nodes = 0;
	for (const [name, xml] of staged.dirty) {
		const serialized = serializeEditedXml(xml, limits, check);
		nodes += serialized.nodes;
		if (nodes > limits.maxTotalXmlNodes)
			fail('LIMIT_XML_TOTAL', 'Edited XML node total exceeds limit.');
		total += serialized.bytes.length - (parts.get(name)?.length ?? 0);
		parts.set(name, serialized.bytes);
	}
	if (total > limits.maxTotalBytes) fail('LIMIT_TOTAL', 'Edited package total exceeds limit.');
	for (const [name, bytes] of staged.added) parts.set(name, new Uint8Array(bytes));
	const bytes = await writeEditedPackage(parts, maxOutput, deadline, check);
	const verified = await openEditablePackage(
		bytes,
		{ ...limits, maxInputBytes: maxOutput, maxRuntimeMs: Math.max(1, deadline - Date.now()) },
		check,
	);
	await visioXml(verified.pkg, pagePart, 'PageContents');
	check();
	return {
		bytes,
		changedParts: [...staged.dirty.keys(), ...staged.added.keys()],
		diagnostics:
			edit.type === 'insert-document-object'
				? []
				: [
						{
							code: 'edit-chart-object-embedded',
							message:
								'The chart was embedded as an Excel workbook object with a metafile preview, as Visio stores Insert > Chart.',
						},
					],
	};
}
