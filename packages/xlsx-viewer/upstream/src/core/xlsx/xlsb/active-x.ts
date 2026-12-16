import { buildContentTypesXml } from '../../opc/content-types';
import { RELATIONSHIP_TYPES as REL } from '../../opc/relationship-types';
import {
	buildRelationshipsXml,
	parseRelationshipsPart,
	relationshipsPartFor,
} from '../../opc/relationships';
import { NS, buildXml, first, parseXml } from '../../xml/index';
import { buttonAssignment } from '../read/form-button';
import { isFormControl } from '../read/form-control';
import type { FormControlObject, Workbook, Worksheet } from '../model';
import { ACTIVEX_CONTENT, readActiveX } from '../read/active-x';
import { isWorkbookTooLargeError } from '../read/limits';
import { CONTENT_TYPES, SourceIndex } from '../read/package';
import { escapeAttr } from '../write/xml-out';
import { legacyPreview, type BinaryObjects, type LegacyPictures } from './objects';
import { projectSheet } from './project-sheet';

function relationships(source: SourceIndex, part: string) {
	const xml = source.text(relationshipsPartFor(part));
	const entries = xml === undefined ? [] : parseRelationshipsPart(xml);
	return new Map(entries.map((rel) => [rel.id, rel]));
}

// The control XML can itself hold the properties, or relate to a persisted
// stream. Its bytes belong to the control. Never instantiate or interpret it.
function persistence(source: SourceIndex, path: string) {
	if (
		!/^xl\/activeX\/[\w.-]+\.xml$/i.test(path) ||
		source.contentType(path)?.toLowerCase() !== ACTIVEX_CONTENT
	)
		return;
	const xml = source.text(path);
	const data = xml && readActiveX(xml);
	if (!data || !data.control.activeX.classId) return;
	if (!data.primary && data.persistence !== 'persistPropertyBag') return;
	const links = relationships(source, path);
	if (links.size !== data.links.size) return;
	const paths = new Set([path]);
	if (links.size) paths.add(relationshipsPartFor(path));
	for (const id of data.links) {
		const rel = links.get(id);
		const stream = rel?.type === REL.activeXBinary && source.target(path, rel);
		if (
			!stream ||
			!/^xl\/activeX\/[\w.-]+\.bin$/i.test(stream) ||
			source.contentType(stream)?.toLowerCase() !== 'application/vnd.ms-office.activex' ||
			!source.byteLength(stream) ||
			source.has(relationshipsPartFor(stream))
		)
			return;
		paths.add(stream);
	}
	return { control: data.control, paths };
}

/** Only a complete group can share the original VML drawing. A fragment of
 * one could leave an orphan picture bound to an unrelated object on save. */
function group(
	source: SourceIndex,
	{ target, report }: BinaryObjects,
	legacy: LegacyPictures,
	frames: FormControlObject[],
	projected: SourceIndex,
	sheet: Worksheet,
) {
	const records = report.activeX;
	const vml = legacy.part;
	if (
		!records?.length ||
		!legacy.complete ||
		records.length > legacy.previews.size ||
		report.unsupported.has('ActiveX controls') ||
		!/^xl\/drawings\/[\w.-]+\.vml$/i.test(vml) ||
		projected.has(vml)
	)
		return;
	const links = relationships(source, target);
	const drawing = links.get(report.legacyDrawingId ?? '');
	if (drawing?.type !== REL.vmlDrawing || source.target(target, drawing) !== vml) return;
	const doc = parseXml(source.text(vml)!);
	const forms = new Map(sheet.drawings.filter(isFormControl).map((item) => [item.shapeId, item]));
	const embedded = new Set(report.embedded?.map((item) => item.shapeId));
	const identities = new Set<string>();
	let filtered = false;
	let assignments = 0;
	for (const shape of Array.from(doc.getElementsByTagNameNS(NS.v, 'shape'))) {
		const name = shape.getAttribute('id')?.toLowerCase();
		if (!name || identities.has(name)) return;
		identities.add(name);
		const spid = shape.getAttributeNS(NS.o, 'spid') || shape.getAttribute('id');
		const id = Number(/^_x0000_s(\d+)$/.exec(spid ?? '')?.[1]);
		const data = first(shape, 'ClientData', NS.xv);
		if (!data) return;
		if (embedded.has(id)) {
			// The converted embedded package writes a fresh DrawingML preview.
			// Keeping its old Pict as well could bind it to a different object.
			if (data.getAttribute('ObjectType') !== 'Pict') return;
			shape.parentNode?.removeChild(shape);
			filtered = true;
			continue;
		}
		const macro = first(data, 'FmlaMacro', NS.xv);
		if (macro) {
			const form = forms.get(id);
			if (
				form?.controlType !== 'button' ||
				!form.assignedMacro ||
				buttonAssignment(macro.textContent ?? '') !== form.assignedMacro
			)
				return;
			assignments++;
		}
	}
	if (assignments !== doc.getElementsByTagNameNS(NS.xv, 'FmlaMacro').length) return;
	const images = relationships(source, vml);
	const usedImages = new Set<string>();
	const byId = new Map(frames.map((frame) => [frame.shapeId, frame]));
	if (byId.size !== frames.length) return;
	const paths = new Set([vml, relationshipsPartFor(vml)]);
	const names = new Set<string>();
	const shapes = new Set<number>();
	const controls: { control: FormControlObject; path: string }[] = [];
	for (const { id, shapeId, name } of records) {
		const rel = links.get(id);
		const path = rel?.type === REL.control && source.target(target, rel);
		const picture = legacy.previews.get(shapeId);
		if (
			!path ||
			!picture ||
			picture.name !== name ||
			shapes.has(shapeId) ||
			embedded.has(shapeId) ||
			names.has(name.toLowerCase()) ||
			!images.has(picture.id)
		)
			return;
		usedImages.add(picture.id);
		shapes.add(shapeId);
		names.add(name.toLowerCase());
		const data = persistence(source, path);
		const preview = legacyPreview(source, legacy, shapeId);
		if (!data || !preview) return;
		for (const item of data.paths) {
			if (paths.has(item) || projected.has(item)) return;
			paths.add(item);
		}
		paths.add(preview.partName);
		const frame = byId.get(shapeId);
		if (frame && (frame.assignedMacro !== undefined || (frame.name && frame.name !== name))) return;
		byId.delete(shapeId);
		controls.push({
			path,
			control: {
				kind: 'formControl',
				controlType: 'other',
				name,
				shapeId,
				...data.control,
				preview: { partName: preview.partName },
				sourceXml: frame?.sourceXml ?? '',
				anchor: frame?.anchor ?? preview.anchor,
				...(frame ? { legacyAnchor: preview.anchor } : { vmlOnly: true }),
			},
		});
	}
	for (const [id, frame] of byId) {
		const form = forms.get(id);
		if (!form || (frame.assignedMacro !== undefined && frame.assignedMacro !== form.assignedMacro))
			return;
	}
	for (const id of legacy.previews.keys()) if (!shapes.has(id) && !embedded.has(id)) return;
	for (const rel of images.values()) {
		if (filtered && !usedImages.has(rel.id)) {
			images.delete(rel.id);
			continue;
		}
		const part = rel.type === REL.image && source.target(vml, rel);
		if (!part || !paths.has(part) || !/^xl\/media\//i.test(part)) return;
	}
	return {
		paths,
		controls,
		drawingXml: filtered ? buildXml(doc.documentElement) : undefined,
		images,
	};
}

export function attachActiveX(
	workbook: Workbook,
	source: SourceIndex,
	sheets: ReadonlyMap<Worksheet, BinaryObjects>,
	pictures: ReadonlyMap<Worksheet, LegacyPictures>,
	frames: ReadonlyMap<Worksheet, FormControlObject[]>,
	warn: (message: string) => void,
): void {
	const parts = (workbook.source ??= { parts: new Map() }).parts;
	const projected = new SourceIndex(parts);
	const types = projected.contentTypes;
	let allowed = false;
	try {
		const mains = [...relationships(source, '').values()].filter(
			(rel) => rel.type === REL.officeDocument,
		);
		const main = mains.length === 1 && source.target('', mains[0]!);
		allowed =
			!!main &&
			main === source.workbookPart() &&
			!workbook.vba?.suspicious &&
			source.contentType(main)?.toLowerCase() ===
				'application/vnd.ms-excel.sheet.binary.macroenabled.main';
	} catch (error) {
		if (isWorkbookTooLargeError(error)) throw error;
	}
	for (const [sheet, input] of sheets) {
		const legacy = pictures.get(sheet);
		let data: ReturnType<typeof group>;
		try {
			if (allowed && legacy)
				data = group(source, input, legacy, frames.get(sheet) ?? [], projected, sheet);
		} catch (error) {
			if (isWorkbookTooLargeError(error)) throw error;
		}
		if (!data || !legacy) {
			workbook.requiresMacroCopy = true;
			input.report.unsupported.add('ActiveX controls');
			continue;
		}
		const { controls, paths } = data;
		for (const path of paths) {
			parts.set(path, source.bytes(path)!);
			if (!path.endsWith('.rels')) types.overrides.set(`/${path}`, source.contentType(path)!);
		}
		if (data.drawingXml) {
			const encoder = new TextEncoder();
			parts.set(legacy.part, encoder.encode(data.drawingXml));
			parts.set(
				relationshipsPartFor(legacy.part),
				encoder.encode(buildRelationshipsXml(data.images)),
			);
		}
		projectSheet(parts, projected, sheet, (link) => {
			const vml = link(REL.vmlDrawing, legacy.part);
			const declarations = controls.map(({ control, path }) => {
				sheet.drawings.push(control);
				legacy.previews.delete(control.shapeId);
				const id = link(REL.control, path);
				return `<control shapeId="${control.shapeId}" name="${escapeAttr(control.name!)}" r:id="${id}"/>`;
			});
			const xml = `<controls xmlns="${NS.x}" xmlns:r="${NS.r}">${declarations.join('')}</controls>`;
			sheet.preserved.set('controls', [xml]);
			sheet.preserved.set(
				'source:controlIds',
				sheet.drawings.flatMap((item) =>
					item.kind === 'formControl' ? [String(item.shapeId)] : [],
				),
			);
			return `<legacyDrawing r:id="${vml}"/>${xml}`;
		});
		warn('ActiveX controls are kept as inactive previews. Their events do not run in the editor.');
	}
	types.defaults.set('rels', CONTENT_TYPES.rels);
	types.defaults.set('xml', CONTENT_TYPES.xml);
	parts.set('[Content_Types].xml', new TextEncoder().encode(buildContentTypesXml(types)));
}
