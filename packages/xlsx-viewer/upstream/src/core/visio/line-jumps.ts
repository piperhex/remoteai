import type { VisioMatrix, VisioPage, VisioShape } from './model';
import { visioPageLayout } from './page-layout';
import { simplifyVisioRoute } from './connector-route';

/** Default jump width in inches at 1:1 scale, measured in Visio 16 (factor * routing spacing). */
export const VISIO_LINE_JUMP_WIDTH = (2 / 3) * 0.125;
/** Connectors and crossings beyond these are drawn without jumps. */
export const VISIO_LINE_JUMP_LIMITS = Object.freeze({ connectors: 2000, segments: 20_000 });

interface Point {
	x: number;
	y: number;
}
interface Segment {
	ax: number;
	ay: number;
	bx: number;
	by: number;
	dx: number;
	dy: number;
	length: number;
	minX: number;
	maxX: number;
	minY: number;
	maxY: number;
	horiz: boolean;
	vert: boolean;
	owner: number;
	ownCode: number;
}
type Polyline = Point[];

const TOKEN = /([MLZmlz]|[A-Za-z])|([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)/g;

/** Replace the cached semicircles on a right-angle route with their original straight runs. */
function withoutCachedJumps(path: string): string {
	return path.replace(
		/ L (-?[\d.]+) (-?[\d.]+) A ([\d.]+) ([\d.]+) 0 [01] [01] (-?[\d.]+) (-?[\d.]+)(?= L )/g,
		(match, x1: string, y1: string, rx: string, ry: string, x2: string, y2: string) => {
			const dx = Math.abs(Number(x2) - Number(x1));
			const dy = Math.abs(Number(y2) - Number(y1));
			return rx === ry &&
				Math.min(dx, dy) < 1e-6 &&
				Math.abs(Math.max(dx, dy) - 2 * Number(rx)) < 1e-5
				? ` L ${x2} ${y2}`
				: match;
		},
	);
}

/** Polylines of a path made only of absolute M and L commands; undefined for anything else. */
function polylines(path: string): Polyline[] | undefined {
	const result: Polyline[] = [];
	let command = '';
	let pending: number | undefined;
	for (const match of path.matchAll(TOKEN)) {
		if (match[1]) {
			if (match[1] !== 'M' && match[1] !== 'L') return undefined;
			if (pending !== undefined) return undefined;
			command = match[1];
			continue;
		}
		const value = Number(match[2]);
		if (!Number.isFinite(value) || !command) return undefined;
		if (pending === undefined) {
			pending = value;
			continue;
		}
		const point = { x: pending, y: value };
		pending = undefined;
		if (command === 'M') {
			result.push([point]);
			command = 'L';
		} else result.at(-1)?.push(point);
	}
	return pending === undefined && result.every((line) => line.length > 1) ? result : undefined;
}

const apply = (m: VisioMatrix, p: Point): Point => ({
	x: m[0] * p.x + m[2] * p.y + m[4],
	y: m[1] * p.x + m[3] * p.y + m[5],
});

/** The page-space route under a connector's jump decorations, for the drag preview router. */
export function connectorRoutePoints(shape: VisioShape): Point[] | undefined {
	if (shape.geometry.length !== 1 || shape.connectorRoute === 'curved') return undefined;
	const lines = polylines(withoutCachedJumps(shape.geometry[0]!.path));
	return lines?.length === 1 ? lines[0]!.map((point) => apply(shape.transform, point)) : undefined;
}
function invert(m: VisioMatrix): VisioMatrix | undefined {
	const det = m[0] * m[3] - m[1] * m[2];
	if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return undefined;
	return [
		m[3] / det,
		-m[1] / det,
		-m[2] / det,
		m[0] / det,
		(m[2] * m[5] - m[3] * m[4]) / det,
		(m[1] * m[4] - m[0] * m[5]) / det,
	];
}
const clean = (value: number) => (Math.abs(value) < 1e-9 ? 0 : Number(value.toFixed(6)));
const text = (p: Point) => `${clean(p.x)} ${clean(p.y)}`;

function makeSegment(a: Point, b: Point, owner: number, ownCode: number): Segment {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const adx = dx < 0 ? -dx : dx;
	const ady = dy < 0 ? -dy : dy;
	return {
		ax: a.x,
		ay: a.y,
		bx: b.x,
		by: b.y,
		dx,
		dy,
		length: Math.hypot(dx, dy),
		minX: a.x < b.x ? a.x : b.x,
		maxX: a.x < b.x ? b.x : a.x,
		minY: a.y < b.y ? a.y : b.y,
		maxY: a.y < b.y ? b.y : a.y,
		// Native Visio classifies slanted straight segments by their predominant axis.
		horiz: adx > ady,
		vert: ady > adx,
		owner,
		ownCode,
	};
}

/** Parameter along `s` where `other` properly crosses it, away from both segments' ends; -1 if none. */
function crossing(s: Segment, other: Segment, margin: number): number {
	const det = s.dx * other.dy - s.dy * other.dx;
	const absDet = det < 0 ? -det : det;
	// Parallel or nearly parallel lines do not jump each other.
	if (absDet < 1e-9 || absDet / (s.length * other.length) < 0.2) return -1;
	const rx = other.ax - s.ax;
	const ry = other.ay - s.ay;
	const t = (rx * other.dy - ry * other.dx) / det;
	const u = (rx * s.dy - ry * s.dx) / det;
	// A line that only touches the other (a T junction or a shared end) does not jump it.
	if (u * other.length < 1e-6 || (1 - u) * other.length < 1e-6) return -1;
	if (t * s.length < margin || (1 - t) * s.length < margin) return -1;
	return t;
}

/** Which of two crossing segments jumps, by the page's LineJumpCode. */
function jumps(code: number, s: Segment, other: Segment): boolean {
	const own = s.ownCode;
	const peer = other.ownCode;
	// Measured in native Visio: conflicting Always/Other policies use the page rule.
	if (own === 4 || peer === 4 || own === 1) return false;
	if (own !== peer) {
		if (own === 2 || peer === 3) return true;
		if (own === 3 || peer === 2) return false;
	}
	if (code === 1) return s.horiz && !other.horiz;
	if (code === 2) return s.vert && !other.vert;
	// Routing order is not stored: "last routed" is taken as the later connector in drawing order.
	if (code === 3 || code === 4) return s.owner > other.owner;
	return code === 5 && s.owner < other.owner;
}

function lowerBoundY(arr: readonly Segment[], y: number): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid]!.ay < y) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function upperBoundY(arr: readonly Segment[], y: number): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid]!.ay <= y) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function lowerBoundX(arr: readonly Segment[], x: number): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid]!.ax < x) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function upperBoundX(arr: readonly Segment[], x: number): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid]!.ax <= x) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

function upperBoundMinX(arr: readonly Segment[], x: number): number {
	let lo = 0;
	let hi = arr.length;
	while (lo < hi) {
		const mid = (lo + hi) >>> 1;
		if (arr[mid]!.minX <= x) lo = mid + 1;
		else hi = mid;
	}
	return lo;
}

/** The drawing commands for one jump from `from` to `to` (page space), mapped to local space. */
function jump(
	style: number,
	from: Point,
	to: Point,
	local: (p: Point) => Point,
	reverse: boolean,
): string {
	const half = Math.hypot(to.x - from.x, to.y - from.y) / 2;
	const ux = (to.x - from.x) / (2 * half),
		uy = (to.y - from.y) / (2 * half);
	// Bulge up for a horizontal line and to the left for a vertical one.
	let nx = -uy,
		ny = ux;
	if (ny < -1e-9 || (Math.abs(ny) <= 1e-9 && nx > 0)) {
		nx = -nx;
		ny = -ny;
	}
	if (reverse) {
		nx = -nx;
		ny = -ny;
	}
	const centre = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
	const at = (along: number, out: number): Point =>
		local({ x: centre.x + ux * along + nx * out, y: centre.y + uy * along + ny * out });
	const end = local(to);
	if (style === 1) return `M ${text(end)}`;
	if (style === 2) return `L ${text(at(-half, half))} L ${text(at(half, half))} L ${text(end)}`;
	if (style >= 3) {
		// Styles 3 to 8 are two to seven straight sides over the same half circle.
		const sides = style - 1;
		let out = '';
		for (let index = 1; index < sides; ++index) {
			const angle = Math.PI - (Math.PI * index) / sides;
			out += `L ${text(at(Math.cos(angle) * half, Math.sin(angle) * half))} `;
		}
		return `${out}L ${text(end)}`;
	}
	const start = local(from),
		top = at(0, half);
	const radius = clean(Math.hypot(end.x - start.x, end.y - start.y) / 2);
	const sweep =
		(end.x - start.x) * (top.y - start.y) - (end.y - start.y) * (top.x - start.x) > 0 ? 0 : 1;
	return `A ${radius} ${radius} 0 0 ${sweep} ${text(end)}`;
}

/** Routable connectors jump; a line drawn with the Line tool neither jumps nor is jumped. */
const connector = (shape: VisioShape, glued: ReadonlySet<string>) =>
	shape.kind === 'connector' &&
	!shape.hidden &&
	!shape.children.length &&
	(shape.connectorRoute !== undefined || glued.has(shape.id));

/**
 * Line jumps of a page: for each top-level connector that crosses another, its geometry paths
 * with a jump at every crossing, by the page's LineJumpCode and LineJumpStyle. Only routable or
 * glued connectors drawn with straight segments take part; curved ones neither jump nor are jumped. Paths are in
 * the shape's own coordinates, index for index with `shape.geometry`; a shape without crossings
 * is not in the map.
 */
export function visioLineJumpPaths(
	page: VisioPage,
	rebuildRightAngleCaches = false,
): Map<VisioShape, string[]> {
	const result = new Map<VisioShape, string[]>();
	const layout = visioPageLayout(page);
	const code = layout.lineJumpCode;
	const glued = new Set(page.connectors.map((connection) => connection.fromShapeId));
	const shapes = page.shapes
		.filter((shape) => connector(shape, glued))
		.slice(0, VISIO_LINE_JUMP_LIMITS.connectors);
	const enabled =
		(code >= 1 && code <= 5) ||
		shapes.some((shape) => shape.lineJumpCode === 2 || shape.lineJumpCode === 3);
	// Visio persists jump decorations inside a dynamic connector's Geometry rows.
	// A straight route's endpoints are authoritative: rebuild its baseline before
	// applying current jump settings, including when jumps have been turned off.
	for (const shape of shapes) {
		if (
			(enabled || rebuildRightAngleCaches) &&
			shape.connectorRoute === 'right-angle' &&
			shape.geometry.length === 1
		) {
			const geometry = shape.geometry[0]!;
			if (geometry.path.includes(' A ') && geometry.stroke && !geometry.fill) {
				const lines = polylines(withoutCachedJumps(geometry.path));
				if (lines?.length === 1) {
					const points = simplifyVisioRoute(lines[0]!);
					result.set(shape, [`M ${points.map(text).join(' L ')}`]);
				}
			}
		}
		if (shape.connectorRoute !== 'straight' || !shape.lineEnds) continue;
		if (shape.geometry.length !== 1) continue;
		const geometry = shape.geometry[0]!;
		if (!geometry.stroke || geometry.fill) continue;
		const { begin, end } = shape.lineEnds;
		if (![begin.x, begin.y, end.x, end.y].every(Number.isFinite)) continue;
		const path = `M ${text(begin)} L ${text(end)}`;
		if (geometry.path !== path) result.set(shape, [path]);
	}
	if (shapes.length < 2 || !enabled) return result;
	const lines: {
		shape: VisioShape;
		owner: number;
		geometry: number;
		first: Point;
		segStart: number;
		segEnd: number;
	}[] = [];
	const segments: Segment[] = [];
	const horizSegs: Segment[] = [];
	const vertSegs: Segment[] = [];
	const slantedSegs: Segment[] = [];
	let hasPeerNot2 = false;
	let hasPeer3 = false;
	shapes.forEach((shape, owner) => {
		const ownCode = shape.lineJumpCode ?? 0;
		if (ownCode !== 2 && ownCode !== 4) hasPeerNot2 = true;
		if (ownCode === 3) hasPeer3 = true;
		shape.geometry.forEach((geometry, index) => {
			if (!geometry.stroke || geometry.fill) return;
			for (const line of polylines(result.get(shape)?.[index] ?? geometry.path) ?? []) {
				const points = line.map((point) => apply(shape.transform, point));
				const segStart = segments.length;
				for (let i = 1; i < points.length; ++i) {
					const seg = makeSegment(points[i - 1]!, points[i]!, owner, ownCode);
					segments.push(seg);
					if (seg.length > 0) {
						if (seg.dy === 0) horizSegs.push(seg);
						else if (seg.dx === 0) vertSegs.push(seg);
						else slantedSegs.push(seg);
					}
				}
				lines.push({
					shape,
					owner,
					geometry: index,
					first: points[0]!,
					segStart,
					segEnd: segments.length,
				});
			}
		});
	});
	if (segments.length > VISIO_LINE_JUMP_LIMITS.segments) return result;
	horizSegs.sort((a, b) => a.ay - b.ay);
	vertSegs.sort((a, b) => a.ax - b.ax);
	slantedSegs.sort((a, b) => a.minX - b.minX);
	const slantedPrefixMaxX = new Float64Array(slantedSegs.length);
	let runMaxX = -Infinity;
	for (let i = 0; i < slantedSegs.length; ++i) {
		const mx = slantedSegs[i]!.maxX;
		if (mx > runMaxX) runMaxX = mx;
		slantedPrefixMaxX[i] = runMaxX;
	}
	const bounded = (value: number | undefined, fallback: number, max: number) =>
		typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= max
			? value
			: fallback;
	const scale = bounded(page.drawingToPageScale, 1, Number.MAX_VALUE);
	const halfX =
		(bounded(layout.lineJumpFactorX, 2 / 3, 10) * bounded(layout.lineToLineX, 0.125, 1e4) * scale) /
		2;
	const halfY =
		(bounded(layout.lineJumpFactorY, 2 / 3, 10) * bounded(layout.lineToLineY, 0.125, 1e4) * scale) /
		2;
	const paths = new Map<VisioShape, Map<number, string[]>>();
	const any = new Set<VisioShape>();
	const hits: number[] = [];
	for (const line of lines) {
		const inverse = invert(line.shape.transform);
		if (!inverse) continue;
		const local = (point: Point) => apply(inverse, point);
		const override = line.shape.lineJumpStyle ?? 0;
		const savedStyle = override >= 1 && override <= 9 ? override : layout.lineJumpStyle;
		const style = savedStyle >= 1 && savedStyle <= 9 ? savedStyle - 1 : 0;
		let out = `M ${text(local(line.first))}`;
		for (let segIndex = line.segStart; segIndex < line.segEnd; ++segIndex) {
			const s = segments[segIndex]!;
			const half = s.vert ? halfY : halfX;
			const mayJump =
				half > 0 &&
				s.length > 0 &&
				s.ownCode !== 1 &&
				s.ownCode !== 4 &&
				((s.ownCode === 2 && hasPeerNot2) ||
					(s.ownCode !== 3 && hasPeer3) ||
					(code === 1 ? s.horiz : code === 2 ? s.vert : code >= 3 && code <= 5));
			if (!mayJump) {
				out += ` L ${text(local({ x: s.bx, y: s.by }))}`;
				continue;
			}
			hits.length = 0;
			const margin = half * 1.5;
			if (s.dy !== 0 && horizSegs.length) {
				const lo = lowerBoundY(horizSegs, s.minY);
				const hi = upperBoundY(horizSegs, s.maxY);
				for (let j = lo; j < hi; ++j) {
					const other = horizSegs[j]!;
					if (
						other.owner !== s.owner &&
						other.minX <= s.maxX &&
						other.maxX >= s.minX &&
						jumps(code, s, other)
					) {
						const t = crossing(s, other, margin);
						if (t >= 0) hits.push(t);
					}
				}
			}
			if (s.dx !== 0 && vertSegs.length) {
				const lo = lowerBoundX(vertSegs, s.minX);
				const hi = upperBoundX(vertSegs, s.maxX);
				for (let j = lo; j < hi; ++j) {
					const other = vertSegs[j]!;
					if (
						other.owner !== s.owner &&
						other.minY <= s.maxY &&
						other.maxY >= s.minY &&
						jumps(code, s, other)
					) {
						const t = crossing(s, other, margin);
						if (t >= 0) hits.push(t);
					}
				}
			}
			if (slantedSegs.length) {
				const hi = upperBoundMinX(slantedSegs, s.maxX);
				for (let j = hi - 1; j >= 0; --j) {
					if (slantedPrefixMaxX[j]! < s.minX) break;
					const other = slantedSegs[j]!;
					if (
						other.owner !== s.owner &&
						other.maxX >= s.minX &&
						other.minY <= s.maxY &&
						other.maxY >= s.minY &&
						jumps(code, s, other)
					) {
						const t = crossing(s, other, margin);
						if (t >= 0) hits.push(t);
					}
				}
			}
			if (hits.length > 1) hits.sort((a, b) => a - b);
			if (hits.length) {
				const length = s.length;
				const direction = s.horiz
					? line.shape.lineJumpDirectionX || layout.lineJumpDirectionX
					: s.vert
						? line.shape.lineJumpDirectionY || layout.lineJumpDirectionY
						: 0;
				const reverse = direction === 2;
				let last = -Infinity;
				for (let h = 0; h < hits.length; ++h) {
					const t = hits[h]!;
					// Crossings closer than one jump share the first jump.
					if ((t - last) * length < half * 2.5) continue;
					last = t;
					const tl = t * length;
					const from: Point = {
						x: s.ax + (s.dx * (tl - half)) / length,
						y: s.ay + (s.dy * (tl - half)) / length,
					};
					const to: Point = {
						x: s.ax + (s.dx * (tl + half)) / length,
						y: s.ay + (s.dy * (tl + half)) / length,
					};
					out += ` L ${text(local(from))} ${jump(style, from, to, local, reverse)}`;
					any.add(line.shape);
				}
			}
			out += ` L ${text(local({ x: s.bx, y: s.by }))}`;
		}
		const byGeometry = paths.get(line.shape) ?? new Map<number, string[]>();
		byGeometry.set(line.geometry, [...(byGeometry.get(line.geometry) ?? []), out]);
		paths.set(line.shape, byGeometry);
	}
	for (const shape of any) {
		const byGeometry = paths.get(shape)!;
		result.set(
			shape,
			shape.geometry.map(
				(geometry, index) =>
					byGeometry.get(index)?.join(' ') ?? result.get(shape)?.[index] ?? geometry.path,
			),
		);
	}
	return result;
}
