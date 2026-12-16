// Bring Forward and Send Backward inside a group: the children of a group (and of a group in a
// group) have a drawing order of their own, which the Selection Pane shows and reorders.
import { buildXml, type XmlElement } from '../../xml/index';
import type { DrawingObject } from '../model';
import type { ShapeNode } from '../model-shapes';
import { type EditContext, sheetAt } from './context';
import { groupElement, pairGroupChildren } from './group-tree';
import { editDrawings, isWorksheetShape } from './native-shapes';

/** Child positions from the top-level group down: `[2, 0]` is the first child of the third child. */
export type GroupPath = readonly number[];

/** The group whose children the last step of `path` indexes, and that child's position. */
function siblings(
	drawing: DrawingObject | undefined,
	path: GroupPath,
): { parent: ShapeNode; index: number } | undefined {
	if (!isWorksheetShape(drawing) || drawing.shape.kind !== 'group' || path.length === 0)
		return undefined;
	let parent = drawing.shape;
	for (const step of path.slice(0, -1)) {
		const next = parent.children?.[step];
		if (next?.kind !== 'group') return undefined;
		parent = next;
	}
	const index = path.at(-1) ?? -1;
	return parent.children?.[index] ? { parent, index } : undefined;
}

export function canReorderGroupChild(
	drawing: DrawingObject | undefined,
	path: GroupPath,
	direction: -1 | 1,
): boolean {
	const found = siblings(drawing, path);
	if (!found || !found.parent.children?.[found.index + direction]) return false;
	// A kept group moves its XML too, so its children must pair with the model's.
	if (isWorksheetShape(drawing) && drawing.sourceXml) {
		const group = groupElement(drawing.sourceXml);
		if (!group || !xmlSiblings(group, drawing.shape, path)) return false;
	}
	return true;
}

/** The XML of the group at `path` (without its last step) in a kept drawing, and its pairs. */
export function xmlSiblings(doc: XmlElement | undefined, shape: ShapeNode, path: GroupPath) {
	let element = doc;
	let node = shape;
	for (const step of path.slice(0, -1)) {
		const pair = element && pairGroupChildren(element, node.children ?? [])?.[step];
		if (!pair || pair.node.kind !== 'group') return undefined;
		element = pair.element;
		node = pair.node;
	}
	return element ? pairGroupChildren(element, node.children ?? []) : undefined;
}

/** Moves the child one place forward (`1`) or backward (`-1`); returns its new path. */
export function reorderGroupChild(
	ctx: EditContext,
	s: number,
	index: number,
	path: GroupPath,
	direction: -1 | 1,
): GroupPath {
	const drawing = sheetAt(ctx.workbook, s).drawings[index];
	const found = siblings(drawing, path);
	if (!found || !isWorksheetShape(drawing) || !canReorderGroupChild(drawing, path, direction))
		return path;
	const from = found.index;
	const to = from + direction;
	let source: string | undefined;
	if (drawing.sourceXml) {
		const group = groupElement(drawing.sourceXml);
		const pairs = group ? xmlSiblings(group, drawing.shape, path) : undefined;
		const moving = pairs?.[from]?.element;
		const other = pairs?.[to]?.element;
		if (!moving || !other || !group) return path;
		other.parentNode?.insertBefore(moving, direction === 1 ? other.nextSibling : other);
		source = buildXml(moving.ownerDocument);
	}
	return editDrawings(ctx, s, direction === 1 ? 'Bring forward' : 'Send backward', () => {
		const children = found.parent.children ?? [];
		const [moved] = children.splice(from, 1);
		if (moved) children.splice(to, 0, moved);
		if (source !== undefined) drawing.sourceXml = source;
		return [...path.slice(0, -1), to];
	});
}
