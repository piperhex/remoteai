import { sliceLabels, type SliceMark } from './chart-svg-slice-labels';
import { chartAxisRatio, chartAxisLabels } from './chart-view-axes';
import { axisTickText, axisLine } from './chart-svg-axes';
import { CHART_INSET_PX, fit, n, text, type Rect } from './chart-svg-util';
import type { ChartViewModel } from './chart-view';
import { chartAreaRect, chartStroke, chartTextAttributes } from './chart-svg-appearance';
import { chartMarkerRadius, chartSeriesMarkerSvg } from './chart-svg-markers';
import type { ChartMarkerSeriesView } from './chart-view-markers';
import { hasOutsideLabels, pointLabels, type PointMark } from './chart-svg-labels';
import { strokeAttributes } from './chart-svg-analysis';
import { POWERPOINT_PRINT_CHART_INSET } from './chart-svg-powerpoint-print';
import { pieSliceExplosions } from './pie-slice-explosion';
import { chartPlotRect } from './chart-svg-plot-layout';
import type { ChartSvgOptions } from './chart-svg-text-metrics';

const MAX_RADAR_SPOKES = 360;

const polar = (cx: number, cy: number, r: number, angle: number): [number, number] => [
	cx + r * Math.sin(angle),
	cy - r * Math.cos(angle),
];

/** An annular (or full) slice path from angle `a0` to `a1`, clockwise from 12 o'clock. */
function slicePath(
	cx: number,
	cy: number,
	r: number,
	inner: number,
	a0: number,
	a1: number,
): string {
	const sweep = a1 - a0;
	if (sweep >= Math.PI * 2 - 1e-9) {
		// A full circle cannot be one arc; draw two halves.
		const mid = a0 + Math.PI;
		return slicePath(cx, cy, r, inner, a0, mid) + slicePath(cx, cy, r, inner, mid, a1);
	}
	const large = sweep > Math.PI ? 1 : 0;
	const [x0, y0] = polar(cx, cy, r, a0);
	const [x1, y1] = polar(cx, cy, r, a1);
	if (inner <= 0)
		return `M${n(cx)},${n(cy)} L${n(x0)},${n(y0)} A${n(r)},${n(r)} 0 ${large} 1 ${n(x1)},${n(y1)} Z`;
	const [ix1, iy1] = polar(cx, cy, inner, a1);
	const [ix0, iy0] = polar(cx, cy, inner, a0);
	return `M${n(x0)},${n(y0)} A${n(r)},${n(r)} 0 ${large} 1 ${n(x1)},${n(y1)} L${n(ix1)},${n(iy1)} A${n(inner)},${n(inner)} 0 ${large} 0 ${n(ix0)},${n(iy0)} Z`;
}

/** Pie (first series) and doughnut (one ring per series) charts. */
export function pieSvg(model: ChartViewModel, area: Rect, options: ChartSvgOptions = {}): string {
	const powerpointPrint = !!options.powerpointPrint;
	// An authored inner plot rectangle frames the pie itself, as it does the cartesian plots.
	const plot = chartPlotRect(model, area, area, model.frameSize);
	const manual = plot !== area;
	const out: string[] = [chartAreaRect(model, 'plotArea', plot)];
	const cx = plot.x + plot.w / 2;
	const cy = plot.y + plot.h / 2;
	// Labels outside the pie (`outEnd`, `bestFit`) need a margin around an automatic plot.
	const margin = !manual && hasOutsideLabels(model) ? Math.min(plot.w, plot.h) * 0.12 : 0;
	const inset = manual ? 0 : powerpointPrint ? POWERPOINT_PRINT_CHART_INSET - CHART_INSET_PX : 4;
	const slices: SliceMark[] = [];
	const rings = model.type === 'doughnut' ? model.series : model.series.slice(0, 1);
	const explosions = rings.map(pieSliceExplosions);
	const maximum = explosions.reduce((max, ring) => Math.max(max, ring.maximum), 0);
	const radius = Math.max(1, Math.min(plot.w, plot.h) / 2 - inset - margin) / (1 + maximum);
	const hole =
		model.type === 'doughnut'
			? (radius * Math.min(90, Math.max(1, model.holeSize ?? 50))) / 100
			: 0;
	const ringSize = (radius - hole) / Math.max(1, rings.length);
	rings.forEach((s, ri) => {
		const outer = radius - ri * ringSize;
		const inner = model.type === 'doughnut' ? outer - ringSize : 0;
		const total = s.values.reduce<number>((sum, v) => sum + (v !== null && v > 0 ? v : 0), 0);
		if (total <= 0) return;
		let angle = (((model.firstSliceAngle ?? 0) % 360) * Math.PI) / 180;
		s.values.forEach((v, i) => {
			if (v === null || v <= 0) return;
			const sweep = (v / total) * Math.PI * 2;
			const distance = outer * (explosions[ri]?.fractions[i] ?? 0);
			const [sliceX, sliceY] = polar(cx, cy, distance, angle + sweep / 2);
			const color = s.pointColors?.[i] ?? s.color;
			const outline = s.pointStrokes?.[i] ?? s.stroke;
			const stroke = outline
				? strokeAttributes(outline)
				: powerpointPrint
					? 'stroke="none"'
					: 'stroke="#FFFFFF" stroke-width="1"';
			out.push(
				`<path d="${slicePath(sliceX, sliceY, outer, inner, angle, angle + sweep)}" fill="${color}" ${stroke}${s.shadowFilter ? ` filter="${s.shadowFilter}"` : ''}/>`,
			);
			slices.push({
				series: s,
				index: i,
				cx: sliceX,
				cy: sliceY,
				outer,
				inner,
				start: angle,
				end: angle + sweep,
			});
			angle += sweep;
		});
	});
	sliceLabels(model, slices, area, out, options);
	return out.join('');
}

/** Radar charts: one closed polyline per series over category spokes. */
export function radarSvg(model: ChartViewModel, area: Rect): string {
	const out: string[] = [chartAreaRect(model, 'plotArea', area)];
	const scale = model.valueAxis;
	const count = model.categories.length;
	if (!scale || count < 1) return '';
	const valueAttrs = chartTextAttributes(model, 'valueAxis', 9);
	const categoryAttrs = chartTextAttributes(model, 'categoryAxis');
	const valueSize = valueAttrs.size ?? 9;
	const categorySize = categoryAttrs.size ?? 10;
	const grid = chartStroke(model, 'gridlineMajor');
	const cx = area.x + area.w / 2;
	const cy = area.y + area.h / 2 + 4;
	const radius = Math.max(1, Math.min(area.w, area.h) / 2 - Math.max(18, categorySize * 1.8));
	const angle = (i: number): number => (i / count) * Math.PI * 2;
	const r = (v: number): number => chartAxisRatio(v, scale, model.axes?.value) * radius;
	const labelEvery = Math.max(
		1,
		Math.ceil(12 / Math.max(1, radius / Math.max(1, scale.ticks.length - 1))),
	);
	// Rings and spokes past what a radar can show would only multiply with the gridlines.
	const spokeEvery = Math.max(1, Math.ceil(count / MAX_RADAR_SPOKES));
	for (const [k, t] of scale.ticks.entries()) {
		const ring = Array.from({ length: Math.ceil(count / spokeEvery) }, (_, i) =>
			polar(cx, cy, r(t), angle(i * spokeEvery)),
		)
			.map(([x, y]) => `${n(x)},${n(y)}`)
			.join(' ');
		if (!model.axes?.value || model.axes.value.source.majorGridlines)
			out.push(
				`<polygon points="${ring}" fill="none" stroke="${grid.color}" stroke-width="${n(grid.width)}"/>`,
			);
		if (
			chartAxisLabels(model.axes?.value) &&
			model.appearance?.valueAxis?.labelsVisible !== false &&
			k % labelEvery === 0
		)
			out.push(
				text(
					cx + 3,
					cy - r(t) + valueSize * 0.3,
					axisTickText(t, model.axes?.value, scale.percent),
					valueAttrs,
				),
			);
	}
	model.categories.forEach((c, i) => {
		if (i % spokeEvery) return;
		const [x, y] = polar(cx, cy, radius, angle(i));
		out.push(axisLine(model, model.axes?.category, 'categoryAxis', cx, cy, x, y));
		const [lx, ly] = polar(cx, cy, radius + 10, angle(i));
		const anchor = Math.abs(lx - cx) < 2 ? 'middle' : lx > cx ? 'start' : 'end';
		if (
			chartAxisLabels(model.axes?.category) &&
			model.appearance?.categoryAxis?.labelsVisible !== false
		)
			out.push(
				text(lx, ly + categorySize * 0.3, fit(c, area.w / 4, categorySize), {
					anchor,
					...categoryAttrs,
				}),
			);
	});
	const marks: PointMark[] = [];
	for (const s of model.series) {
		const vertices = s.values
			.slice(0, count)
			.map((v, i) => polar(cx, cy, r(v ?? scale.min), angle(i)));
		vertices.forEach(([x, y], i) => {
			if (s.values[i] === null) return;
			const markerSeries: ChartMarkerSeriesView = s;
			if (markerSeries.marker || markerSeries.pointMarkers)
				out.push(chartSeriesMarkerSvg(s, i, x, y));
			marks.push({ series: s, index: i, x, y, radius: chartMarkerRadius(s, i) });
		});
		const points = vertices.map(([x, y]) => `${n(x)},${n(y)}`).join(' ');
		out.push(
			`<polygon points="${points}" fill="none" stroke="${s.color}" stroke-width="2"${s.shadowFilter ? ` filter="${s.shadowFilter}"` : ''}/>`,
		);
	}
	pointLabels(model, marks, out);
	return out.join('');
}
