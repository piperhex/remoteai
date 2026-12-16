// Shapes drawn over a chart (`c:userShapes`): the chart's drawing part (`c:userShapes` root, the
// `cdr:` chartDrawing schema) read into the format-neutral drawing shapes the SmartArt reader
// gives, so each format paints them with the shape painter it already has. An anchor places its
// shape by fractions of the chart (`cdr:relSizeAnchor`), or by a fraction and an absolute size
// (`cdr:absSizeAnchor`); `chartUserShapesDrawing` resolves both for the chart's drawn size.
import { readDrawingShapeTree } from '../drawingml/shape-tree';
import type { DiagramDrawing, DiagramDrawingShape, DiagramIssue } from '../diagram/types';
import { parseTransform } from '../drawingml/drawing-geometry';
import { NS, first, parseReadOnlyXml, type XmlDocument, type XmlElement } from '../xml/index';

/** The chartDrawing namespace (`cdr`) of a chart's drawing part. */
export const CHART_DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chartDrawing';

/** A frame in EMU. */
interface Frame {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Where an anchor of a chart drawing puts its shape, relative to the chart. */
export interface ChartDrawingAnchor {
	/** Top-left corner as fractions (0 to 1) of the chart's width and height. */
	from: { x: number; y: number };
	/** Bottom-right corner as fractions of the chart (`cdr:relSizeAnchor`). */
	to?: { x: number; y: number };
	/** Size in EMU (`cdr:absSizeAnchor`). */
	extEmu?: { width: number; height: number };
}

/** One anchor of a chart drawing and the shapes it places. */
export interface ChartUserShapeAnchor extends ChartDrawingAnchor {
	/**
	 * The anchored shape's own box (its `a:xfrm`, or a group's), in the EMU space the shapes'
	 * frames are written in. The anchor maps this box onto its place on the chart.
	 */
	box: Frame;
	shapes: DiagramDrawingShape[];
}

/** A read chart drawing part: its anchors in document order, and what could not be read. */
export interface ChartUserShapes {
	anchors: ChartUserShapeAnchor[];
	issues: DiagramIssue[];
}

const fraction = (marker: XmlElement | undefined, axis: 'x' | 'y'): number => {
	const value = Number.parseFloat(first(marker, axis, CHART_DRAWING_NS)?.textContent ?? '');
	return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
};

/** The anchored element: the first shape, picture, connector or group the anchor holds. */
function anchoredElement(anchor: XmlElement): XmlElement | undefined {
	for (const child of Array.from(anchor.childNodes)) {
		if (child.nodeType !== 1) continue;
		const element = child as XmlElement;
		if (['sp', 'pic', 'cxnSp', 'grpSp', 'graphicFrame'].includes(element.localName)) return element;
	}
	return undefined;
}

/**
 * The anchors of a chart drawing part (`c:userShapes`) in document order, each with the element
 * it places. Malformed XML throws.
 */
export function chartDrawingAnchors(
	source: string | XmlDocument,
): { anchor: ChartDrawingAnchor; element: XmlElement }[] {
	const root = (
		typeof source === 'string' ? parseReadOnlyXml(source, { label: 'Chart drawing' }) : source
	).documentElement;
	const out: { anchor: ChartDrawingAnchor; element: XmlElement }[] = [];
	for (const child of Array.from(root.childNodes)) {
		if (child.nodeType !== 1) continue;
		const node = child as XmlElement;
		const relative = node.localName === 'relSizeAnchor';
		if (!relative && node.localName !== 'absSizeAnchor') continue;
		const element = anchoredElement(node);
		if (!element) continue;
		const fromMarker = first(node, 'from', CHART_DRAWING_NS);
		const from = { x: fraction(fromMarker, 'x'), y: fraction(fromMarker, 'y') };
		if (relative) {
			const toMarker = first(node, 'to', CHART_DRAWING_NS);
			out.push({
				anchor: { from, to: { x: fraction(toMarker, 'x'), y: fraction(toMarker, 'y') } },
				element,
			});
		} else {
			const ext = first(node, 'ext', CHART_DRAWING_NS);
			const size = (name: string) => Number.parseInt(ext?.getAttribute(name) ?? '', 10) || 0;
			out.push({ anchor: { from, extEmu: { width: size('cx'), height: size('cy') } }, element });
		}
	}
	return out;
}

/** The anchor's box on a chart drawn `widthEmu` by `heightEmu`, in the chart's EMU space. */
export function chartAnchorBox(
	anchor: ChartDrawingAnchor,
	widthEmu: number,
	heightEmu: number,
): Frame {
	const x = anchor.from.x * widthEmu;
	const y = anchor.from.y * heightEmu;
	const width = anchor.to ? (anchor.to.x - anchor.from.x) * widthEmu : (anchor.extEmu?.width ?? 0);
	const height = anchor.to
		? (anchor.to.y - anchor.from.y) * heightEmu
		: (anchor.extEmu?.height ?? 0);
	return { x, y, width: Math.max(0, width), height: Math.max(0, height) };
}

/** The anchored element's own box: a group's `a:xfrm`, or the first shape's frame. */
function anchoredBox(element: XmlElement, shapes: DiagramDrawingShape[]): Frame | undefined {
	if (element.localName === 'grpSp')
		return parseTransform(first(first(element, 'grpSpPr', CHART_DRAWING_NS), 'xfrm', NS.a))?.frame;
	return shapes[0]?.frame;
}

/**
 * Reads a chart drawing part into drawing shapes. Malformed XML throws; an anchor whose shape has
 * no usable frame (no `a:xfrm`) is reported in `issues` and left out.
 */
export function parseChartUserShapes(source: string | XmlDocument, part?: string): ChartUserShapes {
	const issues: DiagramIssue[] = [];
	const anchors: ChartUserShapeAnchor[] = [];
	const counter = { next: 0 };
	for (const { anchor, element } of chartDrawingAnchors(source)) {
		const holder = element.parentNode as XmlElement;
		// An anchor holds one shape beside its markers, which the tree reader passes over.
		const shapes = readDrawingShapeTree(holder, CHART_DRAWING_NS, issues, {}, counter);
		const box = anchoredBox(element, shapes);
		if (!box || !shapes.length) {
			issues.push({
				code: 'CHART_DRAWING_SHAPE_UNREADABLE',
				message: `A ${element.localName} over the chart has no usable frame; it is kept in the drawing part.`,
			});
			continue;
		}
		anchors.push({ ...anchor, box, shapes });
	}
	return { anchors, issues: part ? issues.map((issue) => ({ ...issue, part })) : issues };
}

/**
 * The anchors' shapes placed on a chart drawn `widthEmu` by `heightEmu`, as a drawing in the
 * chart's own EMU space (origin at the chart's top-left corner).
 */
export function chartUserShapesDrawing(
	anchors: readonly ChartUserShapeAnchor[],
	widthEmu: number,
	heightEmu: number,
): DiagramDrawing {
	const shapes: DiagramDrawingShape[] = [];
	for (const anchor of anchors) {
		const target = chartAnchorBox(anchor, widthEmu, heightEmu);
		const sx = anchor.box.width > 0 ? target.width / anchor.box.width : 1;
		const sy = anchor.box.height > 0 ? target.height / anchor.box.height : 1;
		const place = (frame: Frame): Frame => ({
			x: target.x + (frame.x - anchor.box.x) * sx,
			y: target.y + (frame.y - anchor.box.y) * sy,
			width: frame.width * sx,
			height: frame.height * sy,
		});
		for (const shape of anchor.shapes)
			shapes.push({
				...shape,
				frame: place(shape.frame),
				...(shape.textFrame ? { textFrame: place(shape.textFrame) } : {}),
			});
	}
	return { shapes, issues: [], extentEmu: { width: widthEmu, height: heightEmu } };
}
