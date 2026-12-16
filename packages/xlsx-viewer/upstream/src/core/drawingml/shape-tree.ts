// The shapes of a DrawingML shape tree (a SmartArt drawing's `dsp:spTree`, a chart drawing's
// anchored `cdr:` shapes) as renderer-neutral drawing shapes in EMU, with each group's child
// mapping applied. Kept out of the diagram area so a chart's drawing can be read without loading
// the SmartArt engine; the diagram reader adds its 3D view through `DrawingShapeTreeHooks`.
import type { DiagramDrawingShape, DiagramIssue, DiagramShape3dView } from '../diagram/types';
import { NS, first, stringAttribute, type XmlElement } from './dom';
import { parseDrawingColorIn } from './drawing-color';
import { parseDrawingEffects } from './drawing-effects';
import { parseDrawingFill, parseDrawingLine } from './drawing-fill';
import { parseDrawingGeometry, parseFrame, parseTransform } from './drawing-geometry';
import { parseDrawingTextBody } from './drawing-text';
import { parseDrawingPictureFill } from './picture-fill';
import { parseDrawingRichTextBody } from './read-text-body';
import { parseStyleReferences } from './style-references';

/** What a caller adds to each shape beyond the shared reading. */
export interface DrawingShapeTreeHooks {
	/** The 3D view of a shape whose `spPr` carries `a:scene3d` or `a:sp3d`. */
	shape3d?: (spPr: XmlElement | undefined) => DiagramShape3dView | undefined;
}

interface GroupTransform {
	offsetX: number;
	offsetY: number;
	scaleX: number;
	scaleY: number;
}
const IDENTITY: GroupTransform = { offsetX: 0, offsetY: 0, scaleX: 1, scaleY: 1 };

/** Maps a child's frame through a group's `chOff/chExt` -> `off/ext` mapping. */
function applyGroup(
	frame: { x: number; y: number; width: number; height: number },
	group: GroupTransform,
) {
	return {
		x: Math.round(group.offsetX + frame.x * group.scaleX),
		y: Math.round(group.offsetY + frame.y * group.scaleY),
		width: Math.round(frame.width * group.scaleX),
		height: Math.round(frame.height * group.scaleY),
	};
}

function groupTransform(group: XmlElement, parent: GroupTransform, ns: string): GroupTransform {
	const xfrm = first(first(group, 'grpSpPr', ns), 'xfrm', NS.a);
	const off = first(xfrm, 'off', NS.a);
	const ext = first(xfrm, 'ext', NS.a);
	const chOff = first(xfrm, 'chOff', NS.a);
	const chExt = first(xfrm, 'chExt', NS.a);
	const num = (element: XmlElement | undefined, name: string) =>
		Number.parseInt(element?.getAttribute(name) ?? '', 10);
	const cx = num(ext, 'cx');
	const cy = num(ext, 'cy');
	const chCx = num(chExt, 'cx');
	const chCy = num(chExt, 'cy');
	if (!off || ![cx, cy, chCx, chCy].every(Number.isFinite) || chCx === 0 || chCy === 0)
		return parent;
	const scaleX = cx / chCx;
	const scaleY = cy / chCy;
	const local: GroupTransform = {
		offsetX: num(off, 'x') - (num(chOff, 'x') || 0) * scaleX,
		offsetY: num(off, 'y') - (num(chOff, 'y') || 0) * scaleY,
		scaleX,
		scaleY,
	};
	// Compose with the enclosing group.
	return {
		offsetX: parent.offsetX + local.offsetX * parent.scaleX,
		offsetY: parent.offsetY + local.offsetY * parent.scaleY,
		scaleX: parent.scaleX * local.scaleX,
		scaleY: parent.scaleY * local.scaleY,
	};
}

function parseShape(
	sp: XmlElement,
	index: number,
	group: GroupTransform,
	issues: DiagramIssue[],
	ns: string,
	hooks: DrawingShapeTreeHooks,
): DiagramDrawingShape | undefined {
	const spPr = first(sp, 'spPr', ns);
	const transform = parseTransform(first(spPr, 'xfrm', NS.a));
	if (!transform) return undefined;
	const modelId =
		stringAttribute(sp, 'modelId') ??
		stringAttribute(first(first(sp, 'nvSpPr', ns), 'cNvPr', ns), 'id') ??
		`dsp-${index}`;
	const { geometry, adjustments, paths, issue } = parseDrawingGeometry(spPr);
	if (issue) issues.push({ code: issue, message: `Shape ${modelId}: ${issue}.` });
	// A degenerate frame is a stale producer extent, except for `line` geometry, whose rails and
	// stems (Timeline and others) are cached with a zero height or width by design.
	const frame = applyGroup(transform.frame, group);
	if ((frame.width <= 0 || frame.height <= 0) && geometry !== 'line') return undefined;

	const shape: DiagramDrawingShape = {
		modelId,
		frame,
		geometry,
		has3d: Boolean(first(spPr, 'scene3d', NS.a) || first(spPr, 'sp3d', NS.a)),
	};
	if (shape.has3d) {
		const view3d = hooks.shape3d?.(spPr);
		if (view3d) shape.view3d = view3d;
	}
	if (transform.rotation !== undefined) shape.rotation = transform.rotation;
	if (transform.flipHorizontal) shape.flipHorizontal = true;
	if (transform.flipVertical) shape.flipVertical = true;
	if (adjustments) shape.adjustments = adjustments;
	if (paths) shape.paths = paths;
	const picture = first(sp, 'blipFill', ns);
	const fill = picture ? parseDrawingPictureFill(picture) : parseDrawingFill(spPr);
	if (fill) shape.fill = fill;
	const line = parseDrawingLine(first(spPr, 'ln', NS.a));
	if (line) shape.line = line;
	const style = first(sp, 'style', ns);
	if (style) shape.style = parseStyleReferences(style);
	const shadow = parseDrawingColorIn(first(first(spPr, 'effectLst', NS.a), 'outerShdw', NS.a));
	if (shadow) shape.shadowColor = shadow;
	const effects = parseDrawingEffects(first(spPr, 'effectLst', NS.a));
	if (effects) shape.effects = effects;
	const txBody = first(sp, 'txBody', ns);
	const text = parseDrawingTextBody(txBody);
	if (text) shape.text = text;
	const body = parseDrawingRichTextBody(txBody);
	if (body) shape.body = body;
	const textFrame = parseFrame(first(sp, 'txXfrm', ns));
	if (textFrame) shape.textFrame = applyGroup(textFrame, group);
	return shape;
}

/**
 * The shapes of a DrawingML shape tree in document order, with each group's `chOff/chExt` mapping
 * applied: `sp`, `pic` and `cxnSp` children whose own elements (`spPr`, `style`, `txBody`) are in the
 * `ns` namespace (the diagram drawing's `dsp`, or a chart drawing's `cdr`). `hooks` adds what only
 * some callers read, and `counter` numbers shapes without an id.
 */
export function readDrawingShapeTree(
	container: XmlElement,
	ns: string,
	issues: DiagramIssue[],
	hooks: DrawingShapeTreeHooks = {},
	counter = { next: 0 },
	group: GroupTransform = IDENTITY,
): DiagramDrawingShape[] {
	const shapes: DiagramDrawingShape[] = [];
	const nodes = container.childNodes;
	for (let i = 0; i < nodes.length; i++) {
		const child = nodes[i];
		if (!child || child.nodeType !== 1) continue;
		const element = child as XmlElement;
		if (
			element.localName === 'sp' ||
			element.localName === 'pic' ||
			element.localName === 'cxnSp'
		) {
			const shape = parseShape(element, counter.next++, group, issues, ns, hooks);
			if (shape) shapes.push(shape);
			else if (element.localName === 'pic')
				issues.push({
					code: 'DIAGRAM_DRAWING_PICTURE_UNREADABLE',
					message:
						'A cached picture has no usable frame; its source is retained in the drawing part.',
				});
		} else if (element.localName === 'grpSp')
			shapes.push(
				...readDrawingShapeTree(
					element,
					ns,
					issues,
					hooks,
					counter,
					groupTransform(element, group, ns),
				),
			);
	}
	return shapes;
}
