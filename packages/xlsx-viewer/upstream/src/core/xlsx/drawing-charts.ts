// Charts of a sheet's drawings, including those held by groups (a group's `graphicFrame` members,
// at any depth), so reference rewriting, sheet copies and cache refreshes see every chart.
import type { ChartObject, DrawingObject } from './model';
import type { ShapeNode } from './model-shapes';

function fromNode(node: ShapeNode, visit: (chart: ChartObject) => void): void {
	if (node.member?.kind === 'chart') visit(node.member);
	for (const child of node.children ?? []) fromNode(child, visit);
}

/** Calls `visit` for every chart: top-level ones and group members. */
export function forEachChart(
	drawings: readonly DrawingObject[],
	visit: (chart: ChartObject) => void,
): void {
	for (const drawing of drawings) {
		if (drawing.kind === 'chart') visit(drawing);
		else if (drawing.kind === 'unsupported' && drawing.shape) fromNode(drawing.shape, visit);
	}
}

function mapNode(node: ShapeNode, map: (chart: ChartObject) => ChartObject): ShapeNode {
	let changed = false;
	const member = node.member?.kind === 'chart' ? map(node.member) : node.member;
	if (member !== node.member) changed = true;
	const children = node.children?.map((child) => {
		const next = mapNode(child, map);
		if (next !== child) changed = true;
		return next;
	});
	return changed
		? { ...node, ...(member ? { member } : {}), ...(children ? { children } : {}) }
		: node;
}

/** The drawing with every chart (also inside groups) replaced by `map`; unchanged when none is. */
export function mapCharts(
	drawing: DrawingObject,
	map: (chart: ChartObject) => ChartObject,
): DrawingObject {
	if (drawing.kind === 'chart') return map(drawing);
	if (drawing.kind !== 'unsupported' || !drawing.shape) return drawing;
	const shape = mapNode(drawing.shape, map);
	return shape === drawing.shape ? drawing : { ...drawing, shape };
}
