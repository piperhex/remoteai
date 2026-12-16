import type { VisioRoutePoint } from './connector-route';
import { connectorPolylinePoint } from './connector-curve-spans';
import { effectiveCells, effectiveRows, stencilTemplate } from './edit-stencil-connector';
import { attribute, children } from './sheet';

/** A connector's local polyline. A row override can change the row type as well as its
 * coordinates, in particular when an instance adds bends to a relative master diagonal. */
export function stencilPath(shape: Element): VisioRoutePoint[] | undefined {
	const types = new Map<number, string>();
	for (const source of [stencilTemplate(shape), shape]) {
		const sections = children(source, 'Section').filter(
			(node) => attribute(node, 'N') === 'Geometry',
		);
		if (sections.length > 1) return undefined;
		for (const row of children(sections[0], 'Row')) {
			const type = attribute(row, 'T');
			if (type) types.set(Number(attribute(row, 'IX')), type);
		}
	}
	const own = effectiveCells(shape);
	const rows = effectiveRows(shape, 'Geometry');
	const path: VisioRoutePoint[] = [];
	for (const [index, row] of [...rows].sort(([a], [b]) => a - b)) {
		const type = types.get(index);
		// A saved jump's chord follows the underlying segment.
		if (!type || !['MoveTo', 'LineTo', 'RelMoveTo', 'RelLineTo', 'ArcTo'].includes(type))
			return undefined;
		const coordinate = (axis: 'X' | 'Y') => {
			const node = row.get(axis);
			const value = node?.hasAttribute('E') ? NaN : Number(attribute(node, 'V'));
			if (!type.startsWith('Rel')) return value;
			return value * Number(attribute(own.get(axis === 'X' ? 'Width' : 'Height'), 'V'));
		};
		const x = coordinate('X'),
			y = coordinate('Y');
		if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
		path.push({ x, y });
	}
	return path.length >= 2 ? path : undefined;
}

/** Preserve the fraction along the old line and the label's offset from that point. */
export function movedStencilLabel(
	shape: Element,
	next: readonly VisioRoutePoint[],
): VisioRoutePoint | undefined {
	if (!children(shape, 'Text').length) return undefined;
	const pins = children(shape, 'Cell').filter((node) =>
		['TxtPinX', 'TxtPinY'].includes(attribute(node, 'N') ?? ''),
	);
	if (!pins.length || pins.some((node) => node.hasAttribute('F'))) return undefined;
	const own = effectiveCells(shape);
	const x = Number(attribute(own.get('TxtPinX'), 'V'));
	const y = Number(attribute(own.get('TxtPinY'), 'V'));
	if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
	const old = stencilPath(shape);
	if (!old) return undefined;
	let total = 0,
		best = Infinity,
		position = 0,
		dx = 0,
		dy = 0;
	for (let i = 1; i < old.length; i++) {
		const a = old[i - 1]!,
			b = old[i]!;
		const vx = b.x - a.x,
			vy = b.y - a.y;
		const length = Math.hypot(vx, vy);
		if (!length) continue;
		const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / (length * length)));
		const ox = x - a.x - t * vx,
			oy = y - a.y - t * vy;
		const distance = Math.hypot(ox, oy);
		if (distance < best) {
			best = distance;
			position = total + t * length;
			dx = ox;
			dy = oy;
		}
		total += length;
	}
	if (!total || !Number.isFinite(total)) return undefined;
	const anchor = connectorPolylinePoint(next, position / total);
	return { x: anchor.x + dx, y: anchor.y + dy };
}
