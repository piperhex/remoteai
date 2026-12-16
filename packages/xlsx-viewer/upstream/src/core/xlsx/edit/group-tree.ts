// Drawings as group content: any picture, chart, shape, connector or group becomes a `ShapeNode`
// tree (`drawingTree`), and the children of a group are matched to the elements of the XML they
// were read from so a regroup keeps each shape's own markup.
import { EMU_PER_PIXEL } from '../../units/constants';
import { NS, buildXml, elements, first, parseXml, type XmlElement } from '../../xml/index';
import type { DrawingObject } from '../model';
import type { ShapeNode } from '../model-shapes';
import type { PixelBox } from '../layout/anchors';
import { selfContainedXml } from '../read/xml-util';
import { equationShapeBranches } from '../shape-equations';
import { patchWordArtShape } from '../word-art';
import { patchNativeShape } from '../write/native-shape';
import { isWorksheetShape } from './native-shapes';

const KINDS = new Map<string, ShapeNode['kind']>([
	['sp', 'shape'],
	['cxnSp', 'connector'],
	['grpSp', 'group'],
	['pic', 'picture'],
	['graphicFrame', 'graphicFrame'],
]);

/** Office Math has one identity across its Choice and Fallback shapes. Other
 * alternate-content wrappers remain opaque and cannot be rebuilt safely. */
function memberKind(element: XmlElement) {
	return element.namespaceURI === NS.xdr
		? KINDS.get(element.localName)
		: equationShapeBranches(element)
			? 'shape'
			: undefined;
}

function hasLinkedContent(node: XmlElement): boolean {
	return (
		(node.namespaceURI === NS.a && ['stCxn', 'endCxn'].includes(node.localName)) ||
		Array.from(node.attributes).some((attr) => attr.namespaceURI === NS.r) ||
		elements(node).some(hasLinkedContent)
	);
}

export const emuFrame = (box: PixelBox): ShapeNode['frame'] => ({
	x: Math.round(box.x * EMU_PER_PIXEL),
	y: Math.round(box.y * EMU_PER_PIXEL),
	width: Math.round(box.w * EMU_PER_PIXEL),
	height: Math.round(box.h * EMU_PER_PIXEL),
});

/** The group element of a kept drawing anchor. */
export function groupElement(sourceXml: string): XmlElement | undefined {
	return elements(parseXml(sourceXml).documentElement).find(
		(child) => child.namespaceURI === NS.xdr && child.localName === 'grpSp',
	);
}

/** The worksheet anchor now sets placement. A chart's old transform is
 * relative to its former group and would place it a second time. */
export function liftedChartXml(xml: string): string {
	const root = parseXml(xml).documentElement;
	const frame = first(root, 'graphicFrame', NS.xdr);
	const transform = first(frame, 'xfrm', NS.xdr);
	const offset = first(transform, 'off', NS.a);
	const extent = first(transform, 'ext', NS.a);
	offset?.setAttribute('x', '0');
	offset?.setAttribute('y', '0');
	extent?.setAttribute('cx', '0');
	extent?.setAttribute('cy', '0');
	return buildXml(root);
}

/**
 * The content elements of a group: everything but its `nvGrpSpPr` and `grpSpPr`. Elements of other
 * namespaces (`mc:AlternateContent` holding a form control) count, so a group that has any is
 * refused rather than rebuilt without them.
 */
export function groupContent(group: XmlElement): XmlElement[] {
	return elements(group).filter(
		(child) =>
			!(child.namespaceURI === NS.xdr && ['nvGrpSpPr', 'grpSpPr'].includes(child.localName)),
	);
}

export interface GroupPair {
	node: ShapeNode;
	element: XmlElement;
}

/**
 * Pairs each child of a group's model with the XML element it was read from, or `undefined` when
 * the two disagree (an element the model does not hold would be lost by rewriting the group).
 */
export function pairGroupChildren(
	group: XmlElement,
	children: readonly ShapeNode[],
): GroupPair[] | undefined {
	const pairs: GroupPair[] = [];
	for (const element of groupContent(group)) {
		const kind = memberKind(element);
		const node = children[pairs.length];
		if (!kind || !node || node.kind !== kind) return undefined;
		pairs.push({ node, element });
	}
	return pairs.length === children.length ? pairs : undefined;
}

/** A copy of `shape` whose leaves carry the XML they were read from (a group is rebuilt from it). */
function treeFromElement(shape: ShapeNode, element: XmlElement): ShapeNode | undefined {
	const copy = structuredClone(shape);
	if (shape.kind !== 'group') {
		if (hasLinkedContent(element)) return undefined;
		copy.sourceShapeXml = selfContainedXml(element);
		return copy;
	}
	const pairs = pairGroupChildren(element, shape.children ?? []);
	if (!pairs) return undefined;
	const children: ShapeNode[] = [];
	for (const { node, element: child } of pairs) {
		const tree =
			node.kind === 'picture' || node.kind === 'graphicFrame'
				? structuredClone(node)
				: treeFromElement(node, child);
		if (!tree) return undefined;
		children.push(tree);
	}
	copy.children = children;
	return copy;
}

function shapeTree(drawing: DrawingObject): ShapeNode | undefined {
	if (!isWorksheetShape(drawing)) return undefined;
	const shape = structuredClone(drawing.shape);
	if (!drawing.sourceXml) {
		// A drawing made here (or a group already rebuilt) holds its content in the model.
		return shape;
	}
	const source = drawing.wordArtEdited
		? patchWordArtShape(drawing.sourceXml, shape)
		: drawing.sourceXml;
	const xml = drawing.shapeEdit ? patchNativeShape(source, shape, drawing.shapeEdit) : source;
	const root = parseXml(xml).documentElement;
	const node = elements(root).find(memberKind);
	if (!node || memberKind(node) !== shape.kind) return undefined;
	return treeFromElement(shape, node);
}

const nodeFields = (
	node: ShapeNode,
	source: {
		name?: string | undefined;
		description?: string | undefined;
		hidden?: boolean | undefined;
	},
) => {
	if (source.name !== undefined) node.name = source.name;
	if (source.description !== undefined) node.description = source.description;
	if (source.hidden) node.hidden = true;
};

/** The group content for a drawing whose unrotated box on the sheet is `box`. */
export function drawingTree(
	drawing: DrawingObject | undefined,
	box: PixelBox,
): ShapeNode | undefined {
	if (!drawing) return undefined;
	const frame = emuFrame(box);
	if (drawing.kind === 'image' || drawing.kind === 'chart') {
		const isImage = drawing.kind === 'image';
		const node: ShapeNode = {
			kind: isImage ? 'picture' : 'graphicFrame',
			geometry: 'rect',
			frame,
			member: structuredClone(drawing),
		};
		nodeFields(node, drawing);
		if (drawing.kind === 'image') {
			if (drawing.rotation) node.rotation = drawing.rotation;
			if (drawing.flipH) node.flipH = true;
			if (drawing.flipV) node.flipV = true;
		}
		return node;
	}
	const tree = shapeTree(drawing);
	if (!tree) return undefined;
	tree.frame = frame;
	return tree;
}

/** True when the drawing can be grouped (and, for a group, rebuilt). */
export function groupable(drawing: DrawingObject | undefined): boolean {
	if (!drawing) return false;
	if (drawing.kind === 'image') return !!drawing.partName;
	if (drawing.kind === 'chart') return true;
	return shapeTree(drawing) !== undefined;
}

/** True when a group holds a chart, directly or in a nested group. */
export function holdsChart(shape: ShapeNode): boolean {
	return shape.kind === 'graphicFrame' || (shape.children ?? []).some((child) => holdsChart(child));
}

/** The children of a group drawing as group content, or `undefined` when it cannot be rebuilt. */
export function groupChildren(drawing: DrawingObject | undefined): ShapeNode[] | undefined {
	if (!isWorksheetShape(drawing) || drawing.shape.kind !== 'group') return undefined;
	const { shape } = drawing;
	if (!shape.childFrame?.width || !shape.childFrame.height || !shape.children?.length)
		return undefined;
	const tree = shapeTree(drawing);
	return tree?.children;
}

/** Whether the drawing is a chart or a group holding one (charts of a group are not shared in collaboration). */
export function drawingHasChart(drawing: DrawingObject | undefined): boolean {
	if (!drawing) return false;
	if (drawing.kind === 'chart') return true;
	return drawing.kind === 'unsupported' && !!drawing.shape && holdsChart(drawing.shape);
}

const holdsShared = (shape: ShapeNode): boolean =>
	shape.kind === 'graphicFrame' ||
	shape.kind === 'picture' ||
	(shape.children ?? []).some(holdsShared);

/**
 * Whether the drawing is shared in collaboration on its own (a chart or a picture) or is a group
 * holding one: members of a group are not shared, so grouping or ungrouping one while shared would
 * make it vanish for collaborators.
 */
export function drawingHasSharedMember(drawing: DrawingObject | undefined): boolean {
	if (!drawing) return false;
	if (drawing.kind === 'chart' || drawing.kind === 'image') return true;
	return drawing.kind === 'unsupported' && !!drawing.shape && holdsShared(drawing.shape);
}
