// The geometry of a 3-D pie, shared by the chart painter (`chart-3d-pie.ts`) and PowerPoint's
// on-slide view model: the disc seen at elevation `rotX` is an ellipse (minor / major = sin rotX),
// thickened by a side wall whose height follows the radius and the tilt. Slices start at twelve
// o'clock (plus the first slice angle and the view's azimuth) and run clockwise. Exploded slices
// shift outward along their bisector, expose their radial cut walls and are painted back-to-front.
//
// Measured from Word 16 PDFs of one 2-slice pie at rotX 5 to 60, explosion 0 to 50% and
// depthPercent 50 to 200 (issue #884), and matched within 1 pt by PowerPoint 16's slide export of
// the same charts: the side wall is 0.242 of the drawn radius times cos rotX whatever the depth,
// the exploded pie's box fills 97.5% of the plot, and the automatic plot sits 11 pt inside the
// chart (the painter's area is already 6 pt in) and shrinks to 86.5% x 85% around the centre when
// the series shows data labels.
import { chartPointsToPixels } from './chart-appearance';
import { resolveChart3DProjection, type Chart3DViewInput } from './chart-3d-projection';
import { n, type Rect } from './chart-svg-util';

const STEP = Math.PI / 45;
const WALL = 0.242;
const FILL = 0.975;
const AUTO_INSET = chartPointsToPixels(5);
const LABEL_FIT_W = 0.865;
const LABEL_FIT_H = 0.85;
const OUTSIDE_LABEL_GAP = chartPointsToPixels(1.75);
const LEADER_TEXT_GAP = chartPointsToPixels(1.6);
const LEADER_TAIL = chartPointsToPixels(4.5);

export interface Chart3DPieGeometry {
	cx: number;
	cy: number;
	/** Horizontal and vertical radius of the top face. */
	rx: number;
	ry: number;
	/** Height of the extrusion in pixels. */
	thickness: number;
}

/**
 * The drawn pie ellipse and wall that fit `area` for a tilt and the largest slice explosion
 * (a fraction of the radius). The unexploded body is centred in `area`.
 */
export function chart3DPieGeometry(
	area: Rect,
	view: Chart3DViewInput,
	explosion = 0,
): Chart3DPieGeometry {
	const tilt =
		(Math.min(90, Math.abs(resolveChart3DProjection('pie3D', view).rotXDeg)) * Math.PI) / 180;
	const sin = Math.min(1, Math.max(0.08, Math.sin(tilt)));
	const wall = WALL * Math.cos(tilt);
	const grow = 1 + Math.max(0, explosion);
	const rx = Math.max(1, FILL * Math.min(area.w / 2 / grow, area.h / (grow * 2 * sin + wall)));
	const thickness = rx * wall;
	return {
		cx: area.x + area.w / 2,
		cy: area.y + (area.h - thickness) / 2,
		rx,
		ry: rx * sin,
		thickness,
	};
}

/**
 * The rectangle a 3-D pie fits: an authored plot as it is, else Office's automatic plot, inset
 * from the chart area and shrunk around its centre when the pie shows data labels.
 */
export function chart3DPieFitArea(plot: Rect, manual: boolean, hasLabels: boolean): Rect {
	if (manual) return plot;
	const w = Math.max(1, plot.w - AUTO_INSET * 2) * (hasLabels ? LABEL_FIT_W : 1);
	const h = Math.max(1, plot.h - AUTO_INSET * 2) * (hasLabels ? LABEL_FIT_H : 1);
	return { x: plot.x + (plot.w - w) / 2, y: plot.y + (plot.h - h) / 2, w, h };
}

/** One face of a slice's side: the front of its rim, or a radial cut of an exploded pie. */
export interface Chart3DPieWall {
	face: 'rim' | 'cut';
	/** SVG `points` of the polygon. */
	points: string;
}

export interface Chart3DPieSlice {
	/** The point's index in the series. */
	index: number;
	/** Start, end and bisector angles in radians, screen y down, and the sweep. */
	a0: number;
	a1: number;
	mid: number;
	sweep: number;
	/** Centre of the (exploded) slice's top face. */
	scx: number;
	scy: number;
	/** The slice's visible walls, in paint order. */
	walls: Chart3DPieWall[];
	/** SVG path of the top face. */
	top: string;
}

const pt = (cx: number, cy: number, rx: number, ry: number, a: number, dy: number): string =>
	`${n(cx + rx * Math.cos(a))},${n(cy + ry * Math.sin(a) + dy)}`;

/** The front-facing parts of the rim between `a0` and `a1` (angles in radians, screen y down). */
function frontRanges(a0: number, a1: number): [number, number][] {
	const out: [number, number][] = [];
	for (let k = Math.floor(a0 / (2 * Math.PI)) - 1; k <= Math.ceil(a1 / (2 * Math.PI)); k++) {
		const lo = Math.max(a0, k * 2 * Math.PI);
		const hi = Math.min(a1, k * 2 * Math.PI + Math.PI);
		if (hi - lo > 1e-6) out.push([lo, hi]);
	}
	return out;
}

function cutWall(
	{ rx, ry, thickness }: Chart3DPieGeometry,
	cx: number,
	cy: number,
	angle: number,
): string {
	const ex = cx + rx * Math.cos(angle);
	const ey = cy + ry * Math.sin(angle);
	return [
		`${n(cx)},${n(cy)}`,
		`${n(ex)},${n(ey)}`,
		`${n(ex)},${n(ey + thickness)}`,
		`${n(cx)},${n(cy + thickness)}`,
	].join(' ');
}

/**
 * The slices of a 3-D pie: positive values only, starting `startDeg` clockwise from twelve
 * o'clock, each pulled out by its explosion (a fraction of the radius).
 */
export function chart3DPieSlices(
	g: Chart3DPieGeometry,
	values: readonly (number | null | undefined)[],
	explosions: readonly number[],
	startDeg: number,
): Chart3DPieSlice[] {
	const total = values.reduce<number>((sum, v) => sum + (v != null && v > 0 ? v : 0), 0);
	if (total <= 0) return [];
	const exploded = explosions.some((e) => e > 0);
	const slices: Chart3DPieSlice[] = [];
	let angle = -Math.PI / 2 + (startDeg * Math.PI) / 180;
	values.forEach((v, index) => {
		if (v == null || v <= 0) return;
		const sweep = (v / total) * Math.PI * 2;
		const a0 = angle;
		const a1 = angle + sweep;
		angle = a1;
		const mid = (a0 + a1) / 2;
		const exp = explosions[index] ?? 0;
		const scx = g.cx + g.rx * exp * Math.cos(mid);
		const scy = g.cy + g.ry * exp * Math.sin(mid);
		const walls: Chart3DPieWall[] = [];
		const full = sweep >= Math.PI * 2 - 1e-6;
		if (exploded && !full && g.thickness > 1e-3) {
			if (Math.cos(a0) < -1e-6) walls.push({ face: 'cut', points: cutWall(g, scx, scy, a0) });
			if (Math.cos(a1) > 1e-6) walls.push({ face: 'cut', points: cutWall(g, scx, scy, a1) });
		}
		for (const [lo, hi] of frontRanges(a0, a1)) {
			const steps = Math.max(2, Math.ceil((hi - lo) / STEP));
			const upper: string[] = [];
			const lower: string[] = [];
			for (let s = 0; s <= steps; s++) {
				const a = lo + ((hi - lo) * s) / steps;
				upper.push(pt(scx, scy, g.rx, g.ry, a, 0));
				lower.push(pt(scx, scy, g.rx, g.ry, a, g.thickness));
			}
			walls.push({ face: 'rim', points: [...upper, ...lower.reverse()].join(' ') });
		}
		const start = pt(scx, scy, g.rx, g.ry, a0, 0);
		const end = pt(scx, scy, g.rx, g.ry, a1, 0);
		const top = full
			? `M${start} A${n(g.rx)},${n(g.ry)} 0 1 1 ${pt(scx, scy, g.rx, g.ry, a0 + Math.PI, 0)} A${n(g.rx)},${n(g.ry)} 0 1 1 ${start} Z`
			: `M${n(scx)},${n(scy)} L${start} A${n(g.rx)},${n(g.ry)} 0 ${sweep > Math.PI ? 1 : 0} 1 ${end} Z`;
		slices.push({ index, a0, a1, mid, sweep, scx, scy, walls, top });
	});
	return slices;
}

/**
 * The order to paint the slices' parts in: an exploded pie back-to-front, each slice's walls
 * under its top; otherwise every wall, then every top.
 */
export function chart3DPiePaintOrder(
	slices: readonly Chart3DPieSlice[],
	exploded: boolean,
): { slice: Chart3DPieSlice; part: 'walls' | 'top' }[] {
	if (exploded) {
		return [...slices]
			.sort((a, b) => Math.sin(a.mid) - Math.sin(b.mid))
			.flatMap((slice) => [
				{ slice, part: 'walls' as const },
				{ slice, part: 'top' as const },
			]);
	}
	return [
		...slices.map((slice) => ({ slice, part: 'walls' as const })),
		...slices.map((slice) => ({ slice, part: 'top' as const })),
	];
}

/**
 * Whether a label sits outside the pie: `outEnd`, and a best-fit label that was dragged (one
 * with a manual layout) or whose slice is too narrow to hold it.
 */
export function chart3DPieLabelOutside(
	position: string | undefined,
	moved: boolean,
	sweep: number,
): boolean {
	const at = position ?? 'bestFit';
	return at === 'outEnd' || (at === 'bestFit' && (moved || sweep < 0.35));
}

/** The centre of an inside label: `ctr`, `inEnd`, or a best-fit label that fits its slice. */
export function chart3DPieInsideLabel(
	slice: Chart3DPieSlice,
	{ rx, ry }: Chart3DPieGeometry,
	position: string | undefined,
): { x: number; y: number } {
	const reach = position === 'ctr' ? 0.55 : position === 'inEnd' ? 0.78 : 0.62;
	return {
		x: slice.scx + rx * reach * Math.cos(slice.mid),
		y: slice.scy + ry * reach * Math.sin(slice.mid),
	};
}

/**
 * An outside label's automatic centre and the rim point its leader starts from. Office anchors
 * the label on the rim, at the foot of the side wall for the front slices, and sets it off along
 * the radius as it runs on the tilted disc (issue #884).
 */
export function chart3DPieOutsideLabel(
	slice: Chart3DPieSlice,
	{ rx, ry, thickness }: Chart3DPieGeometry,
	size: { w: number; h: number },
): { rim: { x: number; y: number }; x: number; y: number } {
	const ux = Math.cos(slice.mid);
	const uy = Math.sin(slice.mid);
	const rim = { x: slice.scx + rx * ux, y: slice.scy + ry * uy + (uy > 0 ? thickness : 0) };
	const dy = uy * (ry / rx);
	const length = Math.hypot(ux, dy) || 1;
	const reach = (Math.abs(ux) * size.w + Math.abs(dy) * size.h) / 2 / length + OUTSIDE_LABEL_GAP;
	return { rim, x: rim.x + (ux / length) * reach, y: rim.y + (dy / length) * reach };
}

/** A label's measured text block, for its leader line. */
export interface Chart3DPieLabelBox {
	w: number;
	h: number;
	/** The number of lines and the first line's baseline below the block's top. */
	lines: number;
	baseline: number;
}

/**
 * The leader line from the rim to a label centred at `placed`. Office's is bent: it runs to a
 * short horizontal tail at the baseline of the label's line nearest the rim and stops outside
 * the text. A label straight above or below its rim point, or `bent` off, gets a straight line
 * to its centre.
 */
export function chart3DPieLeader(
	rim: { x: number; y: number },
	placed: { x: number; y: number },
	box: Chart3DPieLabelBox,
	bent: boolean,
): { x: number; y: number }[] {
	const side = placed.x >= rim.x ? 1 : -1;
	const edgeX = placed.x - side * (box.w / 2 + LEADER_TEXT_GAP);
	const run = side * (edgeX - rim.x);
	if (!bent || run <= 0) return [rim, placed];
	const lines = Math.max(1, box.lines);
	const lineStep = box.h / lines;
	const firstBaseline = placed.y - box.h / 2 + box.baseline;
	const line = Math.min(lines - 1, Math.max(0, Math.round((rim.y - firstBaseline) / lineStep)));
	const baselineY = firstBaseline + line * lineStep;
	const elbowX = edgeX - side * Math.min(LEADER_TAIL, run / 2);
	return [rim, { x: elbowX, y: baselineY }, { x: edgeX, y: baselineY }];
}
