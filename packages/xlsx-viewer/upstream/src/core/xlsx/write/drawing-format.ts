import {
	applyDrawingFrameProperties,
	type DrawingFrameProperties,
} from '../../drawingml/write-frame';
import { drawingShapeStyleRefsXml, type CompleteStyleRefs } from '../../drawingml/shape-style-refs';
import { NS, elements, first, parseXml, type XmlElement } from '../../xml/index';

export type { EffectSlot } from '../../drawingml/write-frame';
export interface DrawingFrameFormat extends DrawingFrameProperties {
	style?: CompleteStyleRefs;
}

export function applyDrawingFrameFormat(node: XmlElement, format: DrawingFrameFormat): void {
	const props = first(node, 'spPr', NS.xdr);
	if (!props) return;
	applyDrawingFrameProperties(props, format);
	const doc = node.ownerDocument;
	if (format.style) {
		const old = first(node, 'style', NS.xdr);
		const refs = drawingShapeStyleRefsXml(format.style);
		const next = parseXml(
			`<xdr:style xmlns:xdr="${NS.xdr}" xmlns:a="${NS.a}">${refs}</xdr:style>`,
		).documentElement;
		const style = doc.importNode(next, true);
		if (old) node.replaceChild(style, old);
		else node.insertBefore(style, props.nextSibling);
	}
}

export function drawingIdentity(node: XmlElement): XmlElement | undefined {
	const nv = elements(node).find(
		(child) => child.namespaceURI === NS.xdr && child.localName.startsWith('nv'),
	);
	return first(nv, 'cNvPr', NS.xdr);
}

export function applyDrawingDescription(node: XmlElement, description: string): void {
	const identity = drawingIdentity(node);
	if (description) identity?.setAttribute('descr', description);
	else identity?.removeAttribute('descr');
}

export function applyDrawingExtent(node: XmlElement, width: number, height: number): void {
	const props = first(node, node.localName === 'grpSp' ? 'grpSpPr' : 'spPr', NS.xdr);
	const ext = first(first(props, 'xfrm', NS.a), 'ext', NS.a);
	ext?.setAttribute('cx', String(width));
	ext?.setAttribute('cy', String(height));
}
