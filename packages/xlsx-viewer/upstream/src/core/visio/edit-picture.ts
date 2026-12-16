import { NS, parseXml } from '../xml/index';
import { relationshipsPartFor, resolvePartPath } from '../opc/relationships';
import { RELATIONSHIP_TYPES } from '../opc/relationship-types';
import { VisioPackage } from './package';
import { decodePath, fail, type VisioPackageLimits } from './package-common';
import { related, visioXml } from './parts';
import { assertShapeIdUnreferenced } from './edit-shape-references';
import { setCell } from './edit-geometry-cells';
import { applyShapeCreationStyles, createShape } from './edit-shape-create';
import { openEditablePackage, writeEditedPackage } from './edit-package';
import { serializeEditedXml } from './edit-text';
import { RasterImageError } from '../drawingml/raster-image';
import { svgPictureBytes } from '../drawingml/static-svg-picture';
import { inspectPictureInput, type VisioPictureMime } from './picture-inspection';
import type { VisioPictureInsertEdit } from './edit-metadata-commands';
import type { EditVsdxResult } from './edit';

const FORMATS: Record<
	VisioPictureMime,
	{ extension: string; compression?: string; type?: 'EnhMetaFile' }
> = {
	'image/png': { extension: 'png', compression: 'PNG' },
	'image/jpeg': { extension: 'jpeg', compression: 'JPEG' },
	'image/gif': { extension: 'gif', compression: 'GIF' },
	'image/bmp': { extension: 'bmp' },
	'image/tiff': { extension: 'tiff', compression: 'TIFF' },
	'image/svg+xml': { extension: 'svg' },
	'image/x-emf': { extension: 'emf', type: 'EnhMetaFile' },
};

export function cloneRoot(root: Element): Element {
	return (root.ownerDocument!.cloneNode(true) as Document).documentElement;
}

/**
 * The new Foreign shape: frame cells, an invisible frame geometry and a ForeignData that carries
 * `foreignAttributes` (a bitmap's compression, or an embedded object's type) and the reference.
 */
export function foreignFrameShape(
	root: Element,
	document: Element,
	edit: Pick<VisioPictureInsertEdit, 'shapeId' | 'x' | 'y' | 'width' | 'height'>,
	relId: string,
	foreignAttributes: Readonly<Record<string, string>>,
): void {
	const shape = createShape(root, edit.shapeId);
	shape.setAttribute('Type', 'Foreign');
	applyShapeCreationStyles(shape, document);
	const node = (name: string) => root.ownerDocument!.createElementNS(root.namespaceURI, name);
	const entries: [string, number, string?][] = [
		['PinX', edit.x],
		['PinY', edit.y],
		['Width', edit.width],
		['Height', edit.height],
		['LocPinX', edit.width / 2, 'Width*0.5'],
		['LocPinY', edit.height / 2, 'Height*0.5'],
		['Angle', 0],
		['FlipX', 0],
		['FlipY', 0],
		['ResizeMode', 0],
		['ImgOffsetX', 0, 'ImgWidth*0'],
		['ImgOffsetY', 0, 'ImgHeight*0'],
		['ImgWidth', edit.width, 'Width*1'],
		['ImgHeight', edit.height, 'Height*1'],
	];
	for (const [name, value, formula] of entries) setCell(shape, name, value, formula);
	const section = node('Section');
	section.setAttribute('N', 'Geometry');
	section.setAttribute('IX', '0');
	for (const [name, value] of [
		['NoFill', 1],
		['NoLine', 1],
		['NoShow', 0],
		['NoSnap', 0],
	] as const)
		setCell(section, name, value);
	for (const [index, [x, y]] of [
		[0, 0],
		[1, 0],
		[1, 1],
		[0, 1],
		[0, 0],
	].entries()) {
		const row = node('Row');
		row.setAttribute('T', index ? 'RelLineTo' : 'RelMoveTo');
		row.setAttribute('IX', String(index + 1));
		setCell(row, 'X', x!);
		setCell(row, 'Y', y!);
		section.appendChild(row);
	}
	shape.appendChild(section);
	const foreign = node('ForeignData');
	for (const [name, value] of Object.entries(foreignAttributes)) foreign.setAttribute(name, value);
	const rel = node('Rel');
	rel.setAttributeNS(NS.r, 'r:id', relId);
	foreign.appendChild(rel);
	shape.appendChild(foreign);
}

/** Embed one validated picture as visio/media part, page relationship and Foreign shape. */
export async function editVsdxPicture(
	pkg: VisioPackage,
	parts: Map<string, Uint8Array>,
	pages: ReadonlyMap<string, string>,
	edit: VisioPictureInsertEdit,
	limits: VisioPackageLimits,
	maxOutput: number,
	deadline: number,
	check: () => void,
): Promise<EditVsdxResult> {
	let info: ReturnType<typeof inspectPictureInput>;
	let image: Uint8Array;
	try {
		info = inspectPictureInput(edit.image);
		image = info.mimeType === 'image/svg+xml' ? svgPictureBytes(info.svg) : edit.image;
	} catch (error) {
		if (error instanceof RasterImageError) fail('INVALID_PICTURE', error.message);
		throw error;
	}
	const format = FORMATS[info.mimeType];
	const path = pages.get(edit.pageId);
	if (!path) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
	await assertShapeIdUnreferenced(pkg, edit.pageId, edit.shapeId, check);
	const root = cloneRoot(await visioXml(pkg, path!, 'PageContents'));
	const document = await visioXml(pkg, (await related(pkg, '', 'document'))!, 'VisioDocument');
	const relsPart = relationshipsPartFor(path!);
	const rels = parts.has(relsPart)
		? cloneRoot(await pkg.readXml(relsPart, 'Relationships'))
		: parseXml(`<Relationships xmlns="${NS.rels}"/>`).documentElement;
	const types = cloneRoot(await pkg.readXml('[Content_Types].xml', 'Types'));
	const taken = new Set([...parts.keys()].map((name) => decodePath(name).toLowerCase()));
	const ids = new Set<string>();
	for (const node of Array.from(types.getElementsByTagNameNS(types.namespaceURI, 'Override'))) {
		const name = node.getAttribute('PartName');
		if (name?.startsWith('/')) taken.add(decodePath(name.slice(1)).toLowerCase());
	}
	for (const node of Array.from(rels.getElementsByTagNameNS(rels.namespaceURI, 'Relationship')))
		ids.add(node.getAttribute('Id') ?? '');
	let index = 1;
	let target = '';
	let media = '';
	do {
		check();
		target = `../media/image${index++}.${format.extension}`;
		media = resolvePartPath(path!, target);
	} while ([...taken].some((name) => name.startsWith(media.toLowerCase().replace(/[^.]+$/, ''))));
	index = 1;
	while (ids.has(`rId${index}`)) index++;
	const relId = `rId${index}`;
	foreignFrameShape(root, document, edit, relId, {
		ForeignType: format.type ?? 'Bitmap',
		...(format.compression ? { CompressionType: format.compression } : {}),
	});
	const relationship = rels.ownerDocument!.createElementNS(rels.namespaceURI, 'Relationship');
	relationship.setAttribute('Id', relId);
	relationship.setAttribute('Type', RELATIONSHIP_TYPES.image);
	relationship.setAttribute('Target', target);
	rels.appendChild(relationship);
	const defaults = Array.from(types.getElementsByTagNameNS(types.namespaceURI, 'Default'));
	const declared = defaults.find(
		(node) => node.getAttribute('Extension')?.toLowerCase() === format.extension,
	);
	if (!declared || declared.getAttribute('ContentType') !== info.mimeType) {
		const entry = types.ownerDocument!.createElementNS(
			types.namespaceURI,
			declared ? 'Override' : 'Default',
		);
		if (declared) entry.setAttribute('PartName', `/${media}`);
		else entry.setAttribute('Extension', format.extension);
		entry.setAttribute('ContentType', info.mimeType);
		// Defaults precede overrides in native packages.
		types.insertBefore(entry, declared ? null : (types.firstElementChild ?? null));
	}
	const dirty = new Map<string, Element>([
		[path!, root],
		[relsPart, rels],
		['[Content_Types].xml', types],
	]);
	if (new Set([...parts.keys(), ...dirty.keys(), media]).size > limits.maxEntries)
		fail('LIMIT_ENTRIES', 'Picture insertion exceeds the package entry limit.');
	let total = [...parts.values()].reduce((sum, bytes) => sum + bytes.length, 0) + image.length;
	let nodes = 0;
	for (const [name, xml] of dirty) {
		const serialized = serializeEditedXml(xml, limits, check);
		nodes += serialized.nodes;
		if (nodes > limits.maxTotalXmlNodes)
			fail('LIMIT_XML_TOTAL', 'Edited XML node total exceeds limit.');
		total += serialized.bytes.length - (parts.get(name)?.length ?? 0);
		if (total > limits.maxTotalBytes) fail('LIMIT_TOTAL', 'Edited package total exceeds limit.');
		parts.set(name, serialized.bytes);
	}
	parts.set(media, image);
	const bytes = await writeEditedPackage(parts, maxOutput, deadline, check);
	const verified = await openEditablePackage(
		bytes,
		{ ...limits, maxInputBytes: maxOutput, maxRuntimeMs: Math.max(1, deadline - Date.now()) },
		check,
	);
	await visioXml(verified.pkg, path!, 'PageContents');
	check();
	return {
		bytes,
		changedParts: [...dirty.keys(), media],
		diagnostics: [
			{
				code: 'edit-picture-experimental',
				message:
					'The picture was embedded as a Foreign shape with a media part. Native Visio reopen fidelity is limited to tested cases.',
			},
		],
	};
}
