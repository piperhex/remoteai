import { NS, buildXml, elements, first, parseXml, type XmlElement } from '../../xml/index';
import type { ShapeNode } from '../model-shapes';
import { drawingContent } from '../read/drawing';
import { attrs } from './xml-out';
import { transform } from './native-shape';

/**
 * A picture or chart member of a group, written from the anchor XML of the drawing object it stands
 * for (`anchored`, as a standalone drawing would be saved): the content element is lifted out of
 * the anchor, given the group's id, visibility and its transform in the group's child space.
 */
export function groupMemberXml(anchored: string, node: ShapeNode, id: number): string {
	if (!anchored) return '';
	const doc = parseXml(
		`<root xmlns:xdr="${NS.xdr}" xmlns:a="${NS.a}" xmlns:r="${NS.r}">${anchored}</root>`,
	);
	const anchor = elements(doc.documentElement)[0];
	const content = anchor && drawingContent(anchor);
	if (!content) return '';
	const identity = content.getElementsByTagNameNS(NS.xdr, 'cNvPr')[0];
	if (identity) {
		identity.setAttribute('id', String(id));
		if (node.name !== undefined) identity.setAttribute('name', node.name);
		if (node.hidden) identity.setAttribute('hidden', '1');
		else identity.removeAttribute('hidden');
	}
	if (content.localName === 'pic') replaceTransform(first(content, 'spPr', NS.xdr), node);
	else if (content.localName === 'graphicFrame') {
		const frame = node.frame;
		const next = parseXml(
			`<root xmlns:xdr="${NS.xdr}" xmlns:a="${NS.a}"><xdr:xfrm><a:off${attrs({ x: Math.round(frame.x), y: Math.round(frame.y) })}/><a:ext${attrs({ cx: Math.round(frame.width), cy: Math.round(frame.height) })}/></xdr:xfrm></root>`,
		);
		const xfrm = elements(next.documentElement)[0];
		const old = first(content, 'xfrm', NS.xdr);
		if (xfrm && old) content.replaceChild(content.ownerDocument.importNode(xfrm, true), old);
	}
	return buildXml(content);
}

function replaceTransform(properties: XmlElement | undefined, node: ShapeNode): void {
	if (!properties) return;
	const template = parseXml(`<root xmlns:a="${NS.a}">${transform(node)}</root>`);
	const xfrm = elements(template.documentElement)[0];
	if (!xfrm) return;
	const next = properties.ownerDocument.importNode(xfrm, true);
	const old = first(properties, 'xfrm', NS.a);
	if (old) properties.replaceChild(next, old);
	else properties.insertBefore(next, properties.firstChild);
}
