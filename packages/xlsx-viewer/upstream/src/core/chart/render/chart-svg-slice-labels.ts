import { placeBestFitLabel } from '../pie-best-fit';
import { applyLabelManualLayout } from '../manual-layout';
import { nudgeOutsideLabels } from '../pie-label-collision';
import { measure, draw, type Measured } from './chart-svg-labels';
import { strokeAttributes } from './chart-svg-analysis';
import { n, type Rect } from './chart-svg-util';
import { EMU_PER_PIXEL } from '../../units/constants';
import type { ChartSeriesView, ChartViewModel } from './chart-view';
import type { ChartLabelView } from './chart-view-labels';
import type { ChartSvgOptions } from './chart-svg-text-metrics';
const GAP = 3;
/** A pie or doughnut slice: its ring and its edge angles (radians clockwise from 12 o'clock). */
export interface SliceMark {
	series: ChartSeriesView;
	index: number;
	cx: number;
	cy: number;
	outer: number;
	inner: number;
	start: number;
	end: number;
}

function labelBand(area: Rect, mark: SliceMark, horizontal: boolean, positive: boolean): Rect {
	const reach = mark.outer + GAP;
	if (horizontal) {
		const x = positive ? mark.cx + reach : area.x;
		const right = positive ? area.x + area.w : mark.cx - reach;
		return { ...area, x, w: right - x };
	}
	const y = positive ? mark.cy + reach : area.y;
	const bottom = positive ? area.y + area.h : mark.cy - reach;
	return { ...area, y, h: bottom - y };
}

function automaticOutsideLabel(
	model: ChartViewModel,
	mark: SliceMark,
	label: ChartLabelView,
	area: Rect,
	direction: readonly [number, number],
	size: number,
	options: ChartSvgOptions,
): { m: Measured; x: number; y: number; bounds: Rect } | undefined {
	const frame = model.frameSize;
	const body = label.textBox;
	if (
		!frame ||
		label.layout ||
		body?.wrap === 'none' ||
		(body?.verticalOverflow !== 'ellipsis' && body?.verticalOverflow !== 'clip')
	)
		return undefined;
	const { top = 0, bottom = 0, left = 0, right = 0 } = body.insetsEmu ?? {};
	// The side margin gives the label its width. Its height is limited to half the chart frame.
	const width = area.w / 2 - mark.outer - GAP - (left + right) / EMU_PER_PIXEL;
	const height = frame.height / 2 - (top + bottom) / EMU_PER_PIXEL;
	if (width < size || height < size) return undefined;
	const m = measure(model, label, width, options, height);
	const reach = mark.outer + GAP;
	const [ux, uy] = direction;
	return {
		m,
		x:
			mark.cx +
			reach * ux +
			(ux < 0 ? -m.w / 2 - right / EMU_PER_PIXEL : m.w / 2 + left / EMU_PER_PIXEL),
		y: mark.cy + reach * uy + (Math.sign(uy) * m.h) / 2,
		bounds: {
			x: left / EMU_PER_PIXEL,
			y: top / EMU_PER_PIXEL,
			w: frame.width - (left + right) / EMU_PER_PIXEL,
			h: frame.height - (top + bottom) / EMU_PER_PIXEL,
		},
	};
}

/**
 * Labels of pie slices: `ctr`, `inEnd`, `outEnd` and `bestFit` (the default), the latter with
 * Office's placement (`placeBestFitLabel`). A doughnut ring only ever centres its labels.
 */
export function sliceLabels(
	model: ChartViewModel,
	marks: readonly SliceMark[],
	area: Rect,
	out: string[],
	options: ChartSvgOptions,
): void {
	const items: {
		mark: SliceMark;
		label: ChartLabelView;
		m: Measured;
		x: number;
		y: number;
		outside: boolean;
		clipped: boolean;
		bounds?: Rect;
	}[] = [];
	for (const mark of marks) {
		const label = mark.series.labels?.[mark.index];
		if (!label) continue;
		let m = measure(model, label);
		const mid = (mark.start + mark.end) / 2;
		const ux = Math.sin(mid);
		const uy = -Math.cos(mid);
		const place = (radius: number): [number, number] => [
			mark.cx + radius * ux,
			mark.cy + radius * uy,
		];
		const position = label.position ?? (model.type === 'doughnut' ? 'ctr' : 'bestFit');
		let x: number;
		let y: number;
		let bounds: Rect | undefined;
		let clipped = false;
		if (position === 'ctr') [x, y] = place(mark.inner + (mark.outer - mark.inner) / 2);
		else if (position === 'inEnd') {
			const extent = (Math.abs(ux) * m.w) / 2 + (Math.abs(uy) * m.h) / 2;
			[x, y] = place(Math.max(0, mark.outer - GAP - extent));
		} else if (position === 'outEnd') {
			const outside = (box: Measured) =>
				place(mark.outer + GAP + (Math.abs(ux) * box.w + Math.abs(uy) * box.h) / 2);
			[x, y] = outside(m);
			const boxed = automaticOutsideLabel(model, mark, label, area, [ux, uy], m.size, options);
			if (boxed) {
				({ m, x, y, bounds } = boxed);
				clipped = true;
			}
			const overflows =
				!bounds &&
				!label.layout &&
				(x - m.w / 2 < area.x ||
					x + m.w / 2 > area.x + area.w ||
					y - m.h / 2 < area.y ||
					y + m.h / 2 > area.y + area.h);
			if (overflows) {
				const horizontalFirst = Math.abs(ux) > Math.abs(uy);
				for (const horizontal of [horizontalFirst, !horizontalFirst]) {
					const band = labelBand(area, mark, horizontal, (horizontal ? ux : uy) > 0);
					if (band.w <= GAP * 2 || band.h <= GAP * 2) continue;
					const wrapped = measure(model, label, band.w - GAP * 2);
					if (wrapped.h + GAP > band.h || wrapped.w > band.w) continue;
					m = wrapped;
					bounds = band;
					break;
				}
				if (!bounds) {
					const [edge] = place(mark.outer + GAP);
					const room = ux < 0 ? edge - area.x : area.x + area.w - edge;
					const limit = Math.min(area.w, Math.max(room, m.size * 4));
					if (m.w > limit) m = measure(model, label, limit);
					bounds = area;
				}
				[x, y] = outside(m);
			}
		} else {
			// The placement works in the SVG angle convention (0 at 3 o'clock).
			const placed = placeBestFitLabel(
				{
					cx: mark.cx,
					cy: mark.cy,
					outerR: mark.outer,
					startAngle: mark.start - Math.PI / 2,
					endAngle: mark.end - Math.PI / 2,
				},
				m.w,
				m.h,
			);
			x = placed.x;
			y = placed.y;
		}
		items.push({
			mark,
			label,
			m,
			x,
			y,
			outside: Math.hypot(x - mark.cx, y - mark.cy) > mark.outer,
			clipped,
			...(bounds && { bounds }),
		});
	}
	const first = marks[0];
	if (!first) return;
	const clipped = items.some((item) => item.clipped);
	const nudges = nudgeOutsideLabels(
		items.flatMap((item, id) =>
			item.outside && !item.label.layout
				? [{ id, x: item.x, y: item.y, w: item.m.w, h: item.m.h }]
				: [],
		),
		{ cx: first.cx, cy: first.cy, r: first.outer },
		clipped ? 0 : first.cy - first.outer,
		clipped ? (model.frameSize?.height ?? area.y + area.h) : first.cy + first.outer,
	);
	for (const [id, item] of items.entries()) {
		const { mark, label, m, bounds } = item;
		const nudge = nudges.find((n) => n.id === id);
		let point = { x: item.x + (nudge?.dx ?? 0), y: item.y + (nudge?.dy ?? 0) };
		if (bounds) {
			point.x = Math.max(bounds.x + m.w / 2, Math.min(point.x, bounds.x + bounds.w - m.w / 2));
			point.y = Math.max(bounds.y + m.h / 2, Math.min(point.y, bounds.y + bounds.h - m.h / 2));
		}
		if (model.frameSize) point = applyLabelManualLayout(label.layout, model.frameSize, point);
		const moved = point.x !== item.x || point.y !== item.y;
		if (label.showLeaderLines !== false && !item.clipped && (item.outside || moved)) {
			const mid = (mark.start + mark.end) / 2;
			const x1 = mark.cx + mark.outer * Math.sin(mid);
			const y1 = mark.cy - mark.outer * Math.cos(mid);
			const x2 = Math.max(point.x - m.w / 2, Math.min(x1, point.x + m.w / 2));
			const y2 = Math.max(point.y - m.h / 2, Math.min(y1, point.y + m.h / 2));
			const stroke = label.leaderLine ?? { color: '#94a3b8', width: 0.75 };
			out.push(
				`<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" ${strokeAttributes(stroke)} data-chart-part="leaderLine"/>`,
			);
		}
		const { layout: _layout, ...fixed } = label;
		draw(m, fixed, point.x, point.y, 'middle', out);
	}
}
