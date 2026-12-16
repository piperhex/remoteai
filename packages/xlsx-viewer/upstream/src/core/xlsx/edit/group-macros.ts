import { NS, type XmlElement } from '../../xml/index';
import type { DrawingObject } from '../model';
import type { ShapeNode } from '../model-shapes';
import { buttonAssignment } from '../read/form-button';
import { directFrame, drawingMacro, hasOtherAction } from './drawing-macros';
import { groupElement, pairGroupChildren } from './group-tree';

/** Resolve a nested drawing's own local assignment. The outer anchor is
 * authoritative for an imported group. A newly grouped drawing retains
 * the original XML or model assignment on each leaf. */
export function groupDrawingMacros(drawing: DrawingObject): ReadonlyMap<ShapeNode, string> {
	const result = new Map<ShapeNode, string>();
	if (drawing.kind !== 'unsupported' || drawing.shape?.kind !== 'group') return result;
	const visit = (node: ShapeNode, element?: XmlElement): void => {
		if (node.hidden || node.equationParagraphs) return;
		if (node.kind === 'group') {
			if (element?.getAttribute('macro') || node.localMacro) return;
			const children = node.children ?? [];
			if (!element) for (const child of children) visit(child);
			else {
				const pairs = pairGroupChildren(element, children);
				for (const pair of pairs ?? []) visit(pair.node, pair.element);
			}
			return;
		}
		if ((node.kind === 'picture' || node.kind === 'graphicFrame') && !node.member) return;
		let name: string | null | undefined;
		if (element) {
			if (element.namespaceURI !== NS.xdr || hasOtherAction(element)) return;
			name = buttonAssignment(element.getAttribute('macro') ?? '');
		} else if (node.member) name = drawingMacro(node.member);
		else if (node.sourceShapeXml) {
			const target = directFrame(node.sourceShapeXml, node.kind === 'connector' ? 'cxnSp' : 'sp');
			name = buttonAssignment(target?.frame.getAttribute('macro') ?? '');
		} else if (node.localMacro) name = buttonAssignment(node.localMacro);
		if (name) result.set(node, name);
	};
	if (!drawing.sourceXml) visit(drawing.shape);
	else if (drawing.sourceXml.includes('macro')) {
		const group = groupElement(drawing.sourceXml);
		if (group) visit(drawing.shape, group);
	}
	return result;
}
