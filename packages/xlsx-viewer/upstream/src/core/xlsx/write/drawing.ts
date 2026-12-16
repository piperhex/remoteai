import { setSvgPictureRelationship } from '../../drawingml/svg-picture';
import { MODEL3D_REL } from '../../drawingml/model3d';
import { applyPictureLayout } from '../../drawingml/picture-layout';
import { applyPictureEffects, parsePictureEffects } from '../../drawingml/picture-effects';
import { applyPictureCrop, parsePictureCrop } from '../../drawingml/picture-crop';
import { RELATIONSHIP_TYPES } from '../../opc/index';
import { relativePartTarget as relativeTarget } from '../../opc/clone-part-graph';
import { xlsxChartKit } from '../chart-engine';
import { forEachChart } from '../drawing-charts';
import { NS, buildXml, elements, first, parseXml } from '../../xml/index';
import type {
	ChartObject,
	DrawingAnchor,
	DrawingObject,
	EmbeddedDocumentObject,
	ImageObject,
	ThemePalette,
	Worksheet,
} from '../model';
import { anchorToPixelBox } from '../layout/anchors';
import { createGridMetrics } from '../layout/metrics';
import { CONTENT_TYPES } from '../read/package';
import { sameModel } from './snapshot';
import { RelationshipSet, type PackageWriter } from './package-writer';
import {
	localPartRelationship,
	model3DFrame,
	modelPartRelationship,
	previewPartRelationship,
} from './local-object';
import { XML_HEADER, escapeAttr } from './xml-out';
import { nativeShapeXml, patchNativeShape } from './native-shape';
import { groupMemberXml } from './group-member';
import { EMU_PER_PIXEL } from '../../units/constants';
import { applyDrawingExtent, applyDrawingFrameFormat } from './drawing-format';
import { writeInkDrawing } from './ink';
import { INK_RELATIONSHIP_TYPE } from '../../drawingml/inkml/constants';
import { patchWordArtShape } from '../word-art';
import { droppedSmartArtDrawings, isRewrittenSmartArt } from './smart-art-rewritten';
import { xlsxSmartArtKit } from '../smart-art-engine';
import { assignedButtonXml, movedControlDrawingXml } from './form-control-anchor';
import { drawingMacroValue } from '../edit/drawing-macros';
import { drawingShell, patchChartFrame } from './drawing-source';

/** A relationship target from `fromPart` to `toPart` (both package part names). */
export { relativeTarget };

const marker = (name: string, m: DrawingAnchor['from']) =>
	`<xdr:${name}><xdr:col>${m.col}</xdr:col><xdr:colOff>${Math.round(m.colOffset)}</xdr:colOff><xdr:row>${m.row}</xdr:row><xdr:rowOff>${Math.round(m.rowOffset)}</xdr:rowOff></xdr:${name}>`;

function anchorXml(anchor: DrawingAnchor, content: string, editAs?: string): string {
	if (anchor.to)
		return `<xdr:twoCellAnchor${editAs ? ` editAs="${editAs}"` : ''}>${marker('from', anchor.from)}${marker('to', anchor.to)}${content}<xdr:clientData/></xdr:twoCellAnchor>`;
	const ext = anchor.ext ?? { cx: 914400, cy: 914400 };
	return `<xdr:oneCellAnchor>${marker('from', anchor.from)}<xdr:ext cx="${Math.round(ext.cx)}" cy="${Math.round(ext.cy)}"/>${content}<xdr:clientData/></xdr:oneCellAnchor>`;
}

/** Rewrites the position of a kept anchor element to the model's (moved) anchor. */
function reanchor(xml: string, anchor: DrawingAnchor): string {
	let doc: ReturnType<typeof parseXml>;
	try {
		doc = parseXml(xml, { label: 'XLSX drawing' });
	} catch {
		return xml;
	}
	const old = doc.documentElement;
	const absolute =
		old.localName === 'absoluteAnchor' &&
		!anchor.to &&
		anchor.from.row === 0 &&
		anchor.from.col === 0;
	const name = anchor.to ? 'twoCellAnchor' : absolute ? 'absoluteAnchor' : 'oneCellAnchor';
	const root = doc.createElementNS(NS.xdr, `xdr:${name}`);
	for (const attribute of Array.from(old.attributes)) {
		if (attribute.name === 'editAs' && name !== 'twoCellAnchor') continue;
		if (attribute.namespaceURI)
			root.setAttributeNS(attribute.namespaceURI, attribute.name, attribute.value);
		else root.setAttribute(attribute.name, attribute.value);
	}
	const ext = anchor.ext ?? { cx: 914400, cy: 914400 };
	const positions = absolute
		? `<xdr:pos x="${Math.round(anchor.from.colOffset)}" y="${Math.round(anchor.from.rowOffset)}"/><xdr:ext cx="${Math.round(ext.cx)}" cy="${Math.round(ext.cy)}"/>`
		: marker('from', anchor.from) +
			(anchor.to
				? marker('to', anchor.to)
				: `<xdr:ext cx="${Math.round(ext.cx)}" cy="${Math.round(ext.cy)}"/>`);
	const holder = parseXml(
		`<xdr:anchor xmlns:xdr="${NS.xdr}">${positions}</xdr:anchor>`,
	).documentElement;
	for (const candidate of Array.from(holder.childNodes)) {
		if (candidate.nodeType !== 1) continue;
		const template = candidate as import('../../xml/index').XmlElement;
		const original = first(old, template.localName, NS.xdr);
		const position = original
			? (original.cloneNode(true) as import('../../xml/index').XmlElement)
			: (doc.importNode(template, true) as import('../../xml/index').XmlElement);
		for (const attribute of Array.from(template.attributes))
			position.setAttribute(attribute.name, attribute.value);
		for (const value of Array.from(template.childNodes)) {
			if (value.nodeType !== 1) continue;
			const item = value as import('../../xml/index').XmlElement;
			const existing = first(position, item.localName, NS.xdr);
			if (existing) existing.textContent = item.textContent;
			else position.appendChild(doc.importNode(item, true));
		}
		root.appendChild(position);
	}
	for (const child of Array.from(old.childNodes)) {
		if (
			child.nodeType === 1 &&
			(child as import('../../xml/index').XmlElement).namespaceURI === NS.xdr &&
			['from', 'to', 'ext', 'pos'].includes(
				(child as import('../../xml/index').XmlElement).localName,
			)
		)
			continue;
		root.appendChild(child);
	}
	doc.replaceChild(root, old);
	return buildXml(doc);
}

function pictureXml(
	image: Pick<ImageObject, 'anchor' | 'name' | 'description' | 'localMacro'>,
	id: number,
	relId: string,
): string {
	const ext = image.anchor.ext ?? { cx: 0, cy: 0 };
	const descr = image.description ? ` descr="${escapeAttr(image.description)}"` : '';
	const macro = image.localMacro ? ` macro="${drawingMacroValue(image.localMacro)}"` : '';
	return (
		`<xdr:pic${macro}><xdr:nvPicPr><xdr:cNvPr id="${id}" name="${escapeAttr(image.name ?? `Picture ${id}`)}"${descr}/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
		`<xdr:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
		`<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(ext.cx)}" cy="${Math.round(ext.cy)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`
	);
}

function frameXml(chart: ChartObject, id: number, relId: string): string {
	const descr = chart.description ? ` descr="${escapeAttr(chart.description)}"` : '';
	const hidden = chart.hidden ? ' hidden="1"' : '';
	return (
		`<xdr:graphicFrame macro="${chart.localMacro ? drawingMacroValue(chart.localMacro) : ''}"><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${escapeAttr(chart.name ?? `Chart ${id}`)}"${descr}${hidden}/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
		'<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm>' +
		`<a:graphic><a:graphicData uri="${NS.c}"><c:chart xmlns:c="${NS.c}" r:id="${relId}"/></a:graphicData></a:graphic></xdr:graphicFrame>`
	);
}

/**
 * Drawing objects as far as saving is concerned: an unedited SmartArt object's diagram, nodes and
 * notices are read from its parts and never written, so only its anchor, name and frame XML count;
 * an edited or inserted one is rewritten (`smart-art.ts`).
 */
export const savedDrawingShape = (objects: readonly DrawingObject[]): unknown[] =>
	objects.map((o) =>
		o.kind === 'smartArt'
			? {
					kind: o.kind,
					anchor: o.anchor,
					name: o.name,
					sourceXml: o.sourceXml,
					...(isRewrittenSmartArt(o) ? { rewritten: true } : {}),
				}
			: o.kind === 'formControl'
				? {
						kind: o.kind,
						anchor: o.anchor,
						shapeId: o.shapeId,
						sourceXml: o.sourceXml,
						...(o.assignmentEdited ? { macro: o.assignedMacro ?? null } : {}),
					}
				: o.kind === 'slicer' || o.kind === 'timeline'
					? // A frame whose slicer is not modelled is the same kept anchor as the placeholder.
						{ kind: 'unsupported', anchor: o.anchor, description: o.kind, sourceXml: o.sourceXml }
					: o,
	);

/**
 * Regenerates a drawing part from the model. Relationships of the source drawing are kept so
 * the anchors of unsupported objects (written back verbatim) still resolve.
 */
export function writeDrawing(
	writer: PackageWriter,
	partName: string,
	objects: readonly DrawingObject[],
	sourceDrawing: string | undefined,
	context?: {
		theme: ThemePalette;
		sheet: Worksheet;
		writeEmbedded: (object: EmbeddedDocumentObject, id: number) => string | undefined;
	},
): boolean {
	const rels = new RelationshipSet();
	const source = writer.source;
	const shell = drawingShell(sourceDrawing ? source?.text(sourceDrawing) : undefined);
	if (!objects.length && !shell.siblings.length) return false;
	// Cached drawings of edited SmartArt are dropped: Excel lays an edited diagram out again.
	const dropped = droppedSmartArtDrawings(objects);
	if (sourceDrawing && source) {
		for (const [id, rel] of source.rels(sourceDrawing)) {
			const target = source.target(sourceDrawing, rel);
			if (target && dropped.has(target)) continue;
			rels.keep(id, rel);
			if (
				target &&
				rel.type !== RELATIONSHIP_TYPES.chart &&
				rel.type !== RELATIONSHIP_TYPES.image &&
				rel.type !== INK_RELATIONSHIP_TYPE &&
				rel.type !== MODEL3D_REL
			)
				writer.carry(target);
		}
	}
	const kept = objects.flatMap((o) => ('sourceXml' in o && o.sourceXml ? [o.sourceXml] : []));
	for (const sibling of shell.siblings) kept.push(sibling.xml);
	let nextId = 2;
	for (const xml of kept) {
		for (const match of xml.matchAll(/cNvPr([^>]*)/g)) {
			const id = /\sid="(\d+)"/.exec(match[1] ?? '');
			if (id) nextId = Math.max(nextId, Number(id[1]) + 1);
		}
	}
	let body = '';
	const writeOne = (object: DrawingObject): string => {
		const cacheContext =
			object.kind === 'smartArt'
				? {
						...(context ? { theme: context.theme } : {}),
						...(context
							? {
									extentEmu: (() => {
										const box = anchorToPixelBox(
											context.sheet,
											object.anchor,
											createGridMetrics(context.sheet, { zoom: 100 }),
										);
										return { width: Math.round(box.w * 9525), height: Math.round(box.h * 9525) };
									})(),
								}
							: {}),
					}
				: {};
		if (object.kind === 'smartArt' && object.inserted) {
			const frame = xlsxSmartArtKit().writeInsertedSmartArt(
				writer,
				object,
				rels,
				(part) => relativeTarget(partName, part),
				nextId++,
				cacheContext,
			);
			return anchorXml(object.anchor, frame);
		}
		if (object.kind === 'formControl') {
			// The control shape sits inside `mc:AlternateContent`: a moved one has its markers and
			// frame rewritten there, an untouched one is kept as read.
			const xml =
				object.moved && context
					? movedControlDrawingXml(object.sourceXml, object.anchor, context.sheet)
					: object.sourceXml;
			return object.assignmentEdited ? assignedButtonXml(xml, object) : xml;
		}
		if (object.kind === 'model3d' || object.kind === 'embeddedObject') {
			const relative = (part: string) => relativeTarget(partName, part);
			const previewId = localPartRelationship(
				writer,
				rels,
				relative,
				previewPartRelationship(object),
			);
			if (!previewId) throw new Error(`Cannot save "${object.name}" without its preview image.`);
			const id = nextId++;
			const picture = pictureXml(object, id, previewId);
			if (object.kind === 'embeddedObject') {
				if (context?.writeEmbedded(object, id)) return anchorXml(object.anchor, picture, 'oneCell');
				throw new Error(
					`Cannot save the embedded document "${object.name}". Its package or anchor is unavailable.`,
				);
			}
			const modelId = localPartRelationship(writer, rels, relative, modelPartRelationship(object));
			if (!modelId) throw new Error(`Cannot save "${object.name}" without its 3D model.`);
			return object.sourceXml && sourceDrawing
				? reanchor(object.sourceXml, object.anchor)
				: anchorXml(
						object.anchor,
						model3DFrame(object, id, modelId, previewId, picture, context?.sheet),
					);
		}
		if (object.kind === 'unsupported' && object.shape && !object.sourceXml) {
			// A group's frame is its box on the sheet, so moving or resizing the anchor moves and
			// scales the children, which stay in their own child space.
			const box =
				context && object.shape.kind === 'group'
					? anchorToPixelBox(
							context.sheet,
							object.anchor,
							createGridMetrics(context.sheet, { zoom: 100 }),
						)
					: undefined;
			const shape = box
				? {
						...object.shape,
						frame: {
							x: Math.round(box.x * EMU_PER_PIXEL),
							y: Math.round(box.y * EMU_PER_PIXEL),
							width: Math.round(box.w * EMU_PER_PIXEL),
							height: Math.round(box.h * EMU_PER_PIXEL),
						},
					}
				: object.shape;
			return anchorXml(
				object.anchor,
				nativeShapeXml(
					shape,
					() => nextId++,
					(member, id) =>
						member.member ? groupMemberXml(writeOne(member.member), member, id) : '',
				),
				object.shape.kind === 'group' ? undefined : 'oneCell',
			);
		}
		if (object.kind === 'unsupported' && object.shape?.wordArt) {
			if (object.wordArtEdited && object.sourceXml) {
				const xml = patchWordArtShape(object.sourceXml, object.shape);
				return reanchor(
					object.shapeEdit ? patchNativeShape(xml, object.shape, object.shapeEdit) : xml,
					object.anchor,
				);
			}
		}
		if (
			object.kind === 'unsupported' &&
			object.chartExSpace &&
			!object.chartExPartName &&
			!object.sourceXml
		) {
			const frame = xlsxChartKit().writeInsertedChartEx(
				writer,
				object.chartExSpace,
				rels,
				(part) => relativeTarget(partName, part),
				nextId++,
			);
			return anchorXml(object.anchor, frame);
		}
		if (object.kind === 'unsupported' && object.chartExSpace && object.chartExPartName) {
			const original = source?.text(object.chartExPartName);
			if (!original) throw new Error('The source extended chart part is missing.');
			const written = xlsxChartKit().writeChartExSpaceOverSource(original, object.chartExSpace);
			if (written !== original) writer.add(object.chartExPartName, written);
		}
		if (object.kind === 'unsupported' && object.shape?.kind === 'group' && object.sourceXml) {
			// The frame and relationship ids survive in the group XML, but the
			// referenced chart part may have new formulas after a structural edit.
			forEachChart([object], (chart) => {
				if (!chart.partName || !source?.has(chart.partName))
					throw new Error('The source chart of a worksheet group is missing.');
				xlsxChartKit().writeChart(writer, chart);
			});
		}
		if (object.kind === 'smartArt' && object.edited && sourceDrawing)
			xlsxSmartArtKit().writeEditedSmartArt(
				writer,
				object,
				rels,
				(part) => relativeTarget(partName, part),
				cacheContext,
			);
		if (
			object.kind === 'unsupported' ||
			object.kind === 'smartArt' ||
			object.kind === 'slicer' ||
			object.kind === 'timeline'
		) {
			// SmartArt and unsupported objects are kept verbatim (their parts are carried with the
			// source drawing's relationships); only the anchor position comes from the model.
			// Without the source drawing's relationships, ids inside the kept XML would dangle.
			if (
				object.sourceXml &&
				(sourceDrawing || !/\br:(?:id|embed|link|pict)\s*=/.test(object.sourceXml))
			)
				return reanchor(
					object.kind === 'unsupported' && object.shape && object.shapeEdit
						? patchNativeShape(object.sourceXml, object.shape, object.shapeEdit)
						: object.sourceXml,
					object.anchor,
				);
			if (object.sourceXml)
				throw new Error('The source drawing is missing. Saving would discard a drawing object.');
			return '';
		}
		if (object.kind === 'image') {
			const bytes = source?.bytes(object.partName);
			if (!bytes?.length) throw new Error(`Cannot save the missing image ${object.partName}.`);
			if (!writer.has(object.partName)) writer.add(object.partName, bytes, object.contentType);
			const relId = rels.ensure(
				RELATIONSHIP_TYPES.image,
				relativeTarget(partName, object.partName),
			);
			const xml =
				object.sourceXml && sourceDrawing
					? reanchor(object.sourceXml, object.anchor)
					: anchorXml(object.anchor, pictureXml(object, nextId++, relId), 'oneCell');
			const imported = Boolean(object.sourceXml && sourceDrawing);
			const picture = parseXml(
				imported
					? xml
					: `<root xmlns:xdr="${NS.xdr}" xmlns:a="${NS.a}" xmlns:r="${NS.r}">${xml}</root>`,
			);
			const fill = picture.getElementsByTagNameNS(NS.xdr, 'blipFill')[0];
			const blip = first(fill, 'blip', NS.a);
			if (blip) {
				blip.setAttributeNS(NS.r, 'r:embed', relId);
				blip.removeAttributeNS(NS.r, 'link');
				const svg = object.svgPartName;
				const vector = svg ? source?.bytes(svg) : undefined;
				if (svg && vector) {
					if (!writer.has(svg)) writer.add(svg, vector, 'image/svg+xml');
					const svgId = rels.ensure(RELATIONSHIP_TYPES.image, relativeTarget(partName, svg));
					setSvgPictureRelationship(blip, svgId);
				}
			}
			const properties = picture.getElementsByTagNameNS(NS.xdr, 'spPr')[0];
			const node = picture.getElementsByTagNameNS(NS.xdr, 'pic')[0];
			if (node && object.frameFormat) applyDrawingFrameFormat(node, object.frameFormat);
			if (node && object.resized) applyDrawingExtent(node, object.resized.cx, object.resized.cy);
			const transform = first(properties, 'xfrm', NS.a);
			if (transform && object.rotation !== undefined) {
				if (object.rotation)
					transform.setAttribute('rot', String(Math.round(object.rotation * 60000)));
				else transform.removeAttribute('rot');
			}
			if (transform) {
				for (const attr of ['flipH', 'flipV'] as const) {
					if (object[attr]) transform.setAttribute(attr, '1');
					else if (object[attr] === false) transform.removeAttribute(attr);
				}
			}
			const identity = picture.getElementsByTagNameNS(NS.xdr, 'cNvPr')[0];
			if (identity) {
				if (object.hidden) identity.setAttribute('hidden', '1');
				else if (object.hidden === false) identity.removeAttribute('hidden');
				if (object.name !== undefined) identity.setAttribute('name', object.name);
				if (object.description !== undefined) identity.setAttribute('descr', object.description);
				else identity.removeAttribute('descr');
			}
			if (
				blip &&
				object.effects !== undefined &&
				!sameModel(object.effects, parsePictureEffects(blip))
			)
				applyPictureEffects(blip, object.effects ?? []);
			if (fill && object.layout !== undefined) applyPictureLayout(fill, object.layout);
			if (fill && object.crop !== undefined && !sameModel(object.crop, parsePictureCrop(fill)))
				applyPictureCrop(fill, object.crop);
			return buildXml(imported ? picture.documentElement : elements(picture.documentElement)[0]!);
		}
		if (object.kind === 'ink') {
			const box = context
				? anchorToPixelBox(
						context.sheet,
						object.anchor,
						createGridMetrics(context.sheet, { zoom: 100 }),
					)
				: { x: 0, y: 0, w: object.width, h: object.height };
			const written = writeInkDrawing(
				writer,
				object,
				rels,
				(part) => relativeTarget(partName, part),
				box,
				() => nextId++,
				Boolean(sourceDrawing),
			);
			return 'kept' in written
				? reanchor(written.kept, object.anchor)
				: anchorXml(object.anchor, written.content, 'oneCell');
		}
		const chartPart = xlsxChartKit().writeChart(writer, object);
		const relId = rels.ensure(RELATIONSHIP_TYPES.chart, relativeTarget(partName, chartPart));
		// Without its source drawing (a chart moved into another workbook), the frame's other
		// relationship ids would dangle, so the chart gets a new frame instead.
		if (object.sourceXml && sourceDrawing)
			return patchChartFrame(reanchor(object.sourceXml, object.anchor), object, relId);
		return anchorXml(object.anchor, frameXml(object, nextId++, relId));
	};
	let sibling = 0;
	for (const [index, object] of objects.entries()) {
		while (sibling < shell.siblings.length && shell.siblings[sibling]!.before <= index)
			body += shell.siblings[sibling++]!.xml;
		body += writeOne(object);
	}
	for (; sibling < shell.siblings.length; sibling++) body += shell.siblings[sibling]!.xml;
	if (!body) return false;
	// Drop relationships to charts, images and ink no longer drawn.
	for (const [id, rel] of [...rels.entries]) {
		if (
			(rel.type === RELATIONSHIP_TYPES.chart ||
				rel.type === RELATIONSHIP_TYPES.image ||
				rel.type === INK_RELATIONSHIP_TYPE ||
				rel.type === MODEL3D_REL) &&
			!body.includes(`"${id}"`)
		)
			rels.entries.delete(id);
	}
	writer.add(
		partName,
		`${XML_HEADER}<xdr:wsDr xmlns:xdr="${NS.xdr}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"${shell.attributes}>${body}</xdr:wsDr>`,
		CONTENT_TYPES.drawing,
	);
	writer.rels(partName, rels);
	for (const rel of rels.entries.values()) {
		if (rel.mode === 'External') continue;
		const target = source
			? source.target(partName, { id: '', type: rel.type, target: rel.target, mode: 'Internal' })
			: undefined;
		if (target && !writer.has(target)) writer.carry(target);
	}
	return true;
}
