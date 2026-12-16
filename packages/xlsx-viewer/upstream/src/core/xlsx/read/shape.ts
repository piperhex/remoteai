// Reads the DrawingML shapes of a worksheet drawing (`xdr:sp`, `xdr:cxnSp`, `xdr:grpSp`) into the
// model the painter draws, through the shared drawingml readers. The XML itself is kept verbatim
// by the drawing reader, so nothing here is written back.
import { parseDrawingShapeStyle } from '../../drawingml/shape-style-refs';
import { parseDrawingFill, parseDrawingLine } from '../../drawingml/drawing-fill';
import { parseDrawingGeometry, parseTransform } from '../../drawingml/drawing-geometry';
import { parseDrawingTextBody } from '../../drawingml/drawing-text';
import { NS, elements, first, type XmlElement } from '../../xml/index';
import type { ShapeNode } from '../model-shapes';
import { readWordArtShape } from '../word-art';
import { equationShapeBranches, readEquationParagraphs } from '../shape-equations';
import { att, boolAttr, selfContainedXml } from './xml-util';
import { readDrawingEffectView } from './drawing-format';
import { nonVisual, readChartFrame, readPictureFrame, type FrameContext } from './drawing-frames';

const xdr = (parent: XmlElement | undefined, local: string) => first(parent, local, NS.xdr);

const MAX_GROUP_DEPTH = 64;

/** Text-only consumers such as PDF export use the matching fallback branch. */
export function readEquationFallback(
	shape: XmlElement | undefined,
): ShapeNode['equationFallbackText'] {
	const fallback = xdr(shape, 'txBody');
	const body = parseDrawingTextBody(fallback);
	const properties = first(fallback, 'bodyPr', NS.a);
	if (body?.text)
		return {
			body,
			...(first(properties, 'spAutoFit', NS.a) && { autoFit: true }),
			...(att(properties, 'wrap') === 'none' && { noWrap: true }),
		};
	return undefined;
}

const EMPTY_MARKER = { row: 0, col: 0, colOffset: 0, rowOffset: 0 };

/** The media part a shape's picture fill embeds, when the drawing's rels name one. */
function fillPicturePart(
	frames: FrameContext,
	relId: string | undefined,
): ShapeNode['fillPicture'] | undefined {
	const rel = relId ? frames.rels.get(relId) : undefined;
	const target = rel && frames.source.target(frames.partName, rel);
	if (!target || !frames.source.has(target)) return undefined;
	return {
		partName: target,
		contentType: frames.source.contentType(target) ?? 'application/octet-stream',
	};
}

/** A picture or chart frame inside a group, with the drawing object it stands for. */
function readMemberNode(element: XmlElement, frames: FrameContext): ShapeNode | undefined {
	const isPicture = element.localName === 'pic';
	const properties = isPicture ? xdr(element, 'spPr') : undefined;
	const transform = parseTransform(
		isPicture ? first(properties, 'xfrm', NS.a) : first(element, 'xfrm', NS.xdr),
	);
	const frame = transform?.frame ?? { x: 0, y: 0, width: 0, height: 0 };
	const anchor = {
		from: { ...EMPTY_MARKER },
		ext: { cx: frame.width, cy: frame.height },
	};
	// Ungroup promotes the member to a worksheet drawing. Keep the frame's
	// own markup so that promotion retains its actions and non-visual data.
	const sourceXml = `<xdr:oneCellAnchor xmlns:xdr="${NS.xdr}" xmlns:a="${NS.a}" xmlns:r="${NS.r}"><xdr:from><xdr:col>0</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>0</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from><xdr:ext cx="${frame.width}" cy="${frame.height}"/>${selfContainedXml(element)}<xdr:clientData/></xdr:oneCellAnchor>`;
	const member = isPicture
		? readPictureFrame(frames, element, anchor, sourceXml, undefined)
		: readChartFrame(frames, element, anchor);
	if (!member || member === 'unreadable') return undefined;
	if (member.kind !== (isPicture ? 'image' : 'chart')) return undefined;
	if (member.kind === 'chart') member.sourceXml = sourceXml;
	const cNvPr = nonVisual(element);
	const node: ShapeNode = {
		kind: isPicture ? 'picture' : 'graphicFrame',
		frame,
		geometry: 'rect',
		member,
	};
	const name = att(cNvPr, 'name');
	if (name) node.name = name;
	const description = att(cNvPr, 'descr');
	if (description) node.description = description;
	if (boolAttr(cNvPr, 'hidden')) node.hidden = true;
	if (transform?.rotation) node.rotation = transform.rotation;
	if (transform?.flipHorizontal) node.flipH = true;
	if (transform?.flipVertical) node.flipV = true;
	return node;
}

/**
 * Reads one shape, connector or group; children of a group are read recursively. With `frames`,
 * the pictures and charts of a group are read too, as members. `ns` is the namespace of the
 * shape's own elements: a worksheet drawing's `xdr`, or a chart drawing's `cdr`.
 */
export function readShapeNode(
	element: XmlElement,
	frames?: FrameContext,
	depth = 0,
	ns: string = NS.xdr,
): ShapeNode | undefined {
	const own = (parent: XmlElement | undefined, local: string) => first(parent, local, ns);
	if (depth > MAX_GROUP_DEPTH) return undefined;
	if (frames && (element.localName === 'pic' || element.localName === 'graphicFrame'))
		return depth > 0 ? readMemberNode(element, frames) : undefined;
	const branches = equationShapeBranches(element);
	if (branches) element = branches.shape;
	const local = element.localName;
	if (local !== 'sp' && local !== 'cxnSp' && local !== 'grpSp') return undefined;
	const isGroup = local === 'grpSp';
	const nv = elements(element).find((node) => node.localName?.startsWith('nv'));
	const cNvPr = own(nv, 'cNvPr');
	const spPr = own(element, isGroup ? 'grpSpPr' : 'spPr');
	const xfrm = first(spPr, 'xfrm', NS.a);
	const transform = parseTransform(xfrm);
	const geometry = isGroup ? { geometry: 'group' } : parseDrawingGeometry(spPr);
	const node: ShapeNode = {
		kind: isGroup ? 'group' : local === 'cxnSp' ? 'connector' : 'shape',
		frame: transform?.frame ?? { x: 0, y: 0, width: 0, height: 0 },
		geometry: geometry.geometry,
	};
	const name = att(cNvPr, 'name');
	if (name) node.name = name;
	const description = att(cNvPr, 'descr');
	if (description) node.description = description;
	if (boolAttr(cNvPr, 'hidden')) node.hidden = true;
	if (att(own(nv, 'cNvSpPr'), 'txBox') === '1') node.textBox = true;
	if (transform?.rotation) node.rotation = transform.rotation;
	if (transform?.flipHorizontal) node.flipH = true;
	if (transform?.flipVertical) node.flipV = true;
	if ('adjustments' in geometry && geometry.adjustments) node.adjustments = geometry.adjustments;
	if ('paths' in geometry && geometry.paths) node.paths = geometry.paths;
	if (!isGroup) {
		const fill = parseDrawingFill(spPr);
		if (fill) node.fill = fill;
		const picture = fill?.kind === 'picture' && frames && fillPicturePart(frames, fill.relId);
		if (picture) node.fillPicture = picture;
		const line = parseDrawingLine(first(spPr, 'ln', NS.a));
		if (line) node.line = line;
		const effects = readDrawingEffectView(spPr);
		if (effects?.shadow) node.shadow = effects.shadow;
		if (effects?.effects.length) node.effects = effects.effects;
		if (first(spPr, 'effectDag', NS.a)) node.effectDag = true;
		if (node.effectDag || first(spPr, 'effectLst', NS.a)) node.hasExplicitEffects = true;
		const style = parseDrawingShapeStyle(own(element, 'style'));
		if (style) node.style = style;
		const body = own(element, 'txBody');
		if (first(body, 'bodyPr', NS.a)?.getAttribute('wrap') === 'none') node.wrapText = false;
		const text = parseDrawingTextBody(body);
		const equations = readEquationParagraphs(element, branches?.fallback);
		if (equations) {
			node.equationParagraphs = equations;
			const fallback = readEquationFallback(branches?.fallback);
			if (fallback) node.equationFallbackText = fallback;
		}
		if (text && (text.text || equations)) node.text = text;
		const wordArt = node.textBox && readWordArtShape(body);
		if (wordArt) node.wordArt = wordArt;
		return node;
	}
	const childFrame = parseFrameOf(first(xfrm, 'chOff', NS.a), first(xfrm, 'chExt', NS.a));
	if (childFrame) node.childFrame = childFrame;
	node.children = elements(element).flatMap((child) => {
		const read = readShapeNode(child, frames, depth + 1, ns);
		return read ? [read] : [];
	});
	return node;
}

function parseFrameOf(off: XmlElement | undefined, ext: XmlElement | undefined) {
	if (!off || !ext) return undefined;
	return {
		x: Number(att(off, 'x') ?? 0),
		y: Number(att(off, 'y') ?? 0),
		width: Number(att(ext, 'cx') ?? 0),
		height: Number(att(ext, 'cy') ?? 0),
	};
}
