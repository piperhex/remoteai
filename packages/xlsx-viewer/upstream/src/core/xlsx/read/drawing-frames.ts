// Pictures and chart frames of a worksheet drawing (`xdr:pic`, `xdr:graphicFrame`), read the same
// way whether they sit in an anchor of their own or inside a group (`readShapeNode` resolves the
// members of a group through these).
import { parseDrawingShapeStyle } from '../../drawingml/shape-style-refs';
import { parseDrawingGeometry, parseTransform } from '../../drawingml/drawing-geometry';
import { parseDrawingLine } from '../../drawingml/drawing-fill';
import { svgPictureRelationship } from '../../drawingml/svg-picture';
import { parsePictureLayout } from '../../drawingml/picture-layout';
import { parsePictureEffects } from '../../drawingml/picture-effects';
import { parsePictureCrop } from '../../drawingml/picture-crop';
import { readScene3DValues, readText3DValues } from '../../drawingml/read-3d-values';
import { DOM_3D_READER } from '../../drawingml/read-text-3d';
import { NS, elements, first, relAttr, type XmlElement } from '../../xml/index';
import type { ChartObject, DrawingAnchor, DrawingObject } from '../model';
import type { Relationship } from '../../opc/index';
import { xlsxChartKit } from '../chart-engine';
import type { SourceIndex } from './package';
import { embeddedPicture, type EmbeddedObjectDeclarations } from './local-object';
import { readDrawingEffectView } from './drawing-format';
import { att, boolAttr } from './xml-util';

const xdr = (parent: ParentNode | null | undefined, local: string) => first(parent, local, NS.xdr);

/** What the frame readers need to resolve relationships of the drawing part. */
export interface FrameContext {
	source: SourceIndex;
	partName: string;
	rels: Map<string, Relationship>;
	embedded?: EmbeddedObjectDeclarations | undefined;
	warn: (message: string) => void;
}

/** The non-visual properties (`cNvPr`) of a drawing object. */
export function nonVisual(content: XmlElement): XmlElement | undefined {
	const nv = elements(content).find((node) => node.localName?.startsWith('nv'));
	return xdr(nv, 'cNvPr');
}

/** An `xdr:pic`; `undefined` when its image is linked or missing. */
export function readPictureFrame(
	ctx: FrameContext,
	content: XmlElement,
	anchor: DrawingAnchor,
	sourceXml: string,
	editAs: string | undefined,
): DrawingObject | undefined {
	const { source, partName, rels } = ctx;
	const cNvPr = nonVisual(content);
	const name = att(cNvPr, 'name');
	const blipFill = xdr(content, 'blipFill');
	const blip = first(blipFill, 'blip', NS.a);
	const rel = rels.get(relAttr(blip, 'embed') ?? '');
	const target = rel ? source.target(partName, rel) : undefined;
	if (!target || !source.has(target)) return undefined;
	const image: DrawingObject = {
		kind: 'image',
		anchor,
		sourceXml,
		...(blipFill ? { layout: parsePictureLayout(blipFill) } : {}),
		...(parsePictureCrop(blipFill) ? { crop: parsePictureCrop(blipFill)! } : {}),
		...(parsePictureEffects(blip).length ? { effects: parsePictureEffects(blip) } : {}),
		partName: target,
		contentType: source.contentType(target) ?? 'application/octet-stream',
	};
	const svgId = svgPictureRelationship(blip);
	const svgRel = svgId ? rels.get(svgId) : undefined;
	const svgPart = svgRel ? source.target(partName, svgRel) : undefined;
	if (svgPart && source.contentType(svgPart) === 'image/svg+xml' && source.has(svgPart))
		image.svgPartName = svgPart;
	const properties = xdr(content, 'spPr');
	const line = parseDrawingLine(first(properties, 'ln', NS.a));
	const effects = readDrawingEffectView(properties);
	if (line) image.line = line;
	if (effects?.shadow) image.shadow = effects.shadow;
	if (effects?.effects.length) image.frameEffects = effects.effects;
	const scene3d = first(properties, 'scene3d', NS.a);
	const shape3d = first(properties, 'sp3d', NS.a);
	if (scene3d) image.scene3d = readScene3DValues(scene3d, DOM_3D_READER);
	if (shape3d) image.shape3d = readText3DValues(shape3d, DOM_3D_READER);
	if (first(properties, 'effectDag', NS.a)) image.effectDag = true;
	if (image.effectDag || first(properties, 'effectLst', NS.a)) image.hasExplicitEffects = true;
	const style = parseDrawingShapeStyle(xdr(content, 'style'));
	if (style) image.style = style;
	const geometry = parseDrawingGeometry(properties);
	image.geometry = geometry.geometry;
	if ('adjustments' in geometry && geometry.adjustments) image.adjustments = geometry.adjustments;
	const transform = parseTransform(first(properties, 'xfrm', NS.a));
	if (anchor.to && (editAs === 'oneCell' || editAs === 'absolute')) {
		const frame = transform?.frame;
		if (frame && frame.width > 0 && frame.height > 0)
			image.fixedExtent = { cx: frame.width, cy: frame.height };
	}
	if (transform?.rotation) image.rotation = transform.rotation;
	if (transform?.flipHorizontal) image.flipH = true;
	if (transform?.flipVertical) image.flipV = true;
	if (boolAttr(cNvPr, 'hidden')) image.hidden = true;
	if (name) image.name = name;
	const descr = att(cNvPr, 'descr');
	if (descr) image.description = descr;
	return embeddedPicture(image, att(cNvPr, 'id'), ctx.embedded) ?? image;
}

/**
 * A chart `xdr:graphicFrame`: the chart, `'unreadable'` when its part fails to parse, or
 * `undefined` when the frame holds no chart part.
 */
export function readChartFrame(
	ctx: FrameContext,
	content: XmlElement,
	anchor: DrawingAnchor,
): ChartObject | 'unreadable' | undefined {
	const { source, partName, rels, warn } = ctx;
	const cNvPr = nonVisual(content);
	const name = att(cNvPr, 'name');
	const data = first(first(content, 'graphic', NS.a), 'graphicData', NS.a);
	const chartRef = first(data, 'chart', NS.c);
	const rel = rels.get(relAttr(chartRef, 'id') ?? '');
	const target = rel ? source.target(partName, rel) : undefined;
	const chartXml = target ? source.text(target) : undefined;
	if (!target || !chartXml) return undefined;
	try {
		// The chart engine has loaded: `loadXlsx` waits for it when the package has a chart part.
		const { parseChart, readChartPaletteId, readChartStylePart } = xlsxChartKit();
		const cuts = source.chartPoints.cuts;
		const chart = parseChart(chartXml, anchor, target, name, source.chartPoints);
		// The frame's alt text is what a reader is told the chart shows; a picture has
		// always kept its own, and the chart's was both unread and dropped on save.
		const frameDescr = att(cNvPr, 'descr');
		if (frameDescr) chart.description = frameDescr;
		if (boolAttr(cNvPr, 'hidden')) chart.hidden = true;
		if (source.chartPoints.cuts > cuts)
			warn(`Chart ${target} shows fewer blank points than it declares; all are saved.`);
		const id = readChartPaletteId(source, target);
		if (id !== undefined) chart.colorPalette = id;
		const style = readChartStylePart(source, target, warn);
		if (style) chart.styleDefinition = style;
		if (chart.editBlocked) warn(chart.editBlocked);
		return chart;
	} catch {
		warn(`Chart ${target} could not be read; it is kept but not shown.`);
		return 'unreadable';
	}
}
