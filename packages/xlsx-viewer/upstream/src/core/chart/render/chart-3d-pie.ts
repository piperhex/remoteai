// A 3-D pie painted as SVG. Its geometry, label anchors and leaders are shared with PowerPoint's
// on-slide view model (`chart-3d-pie-geometry.ts`).
import { applyLabelManualLayout, hasManualLayoutFields } from '../manual-layout';
import type { Chart3DViewInput } from './chart-3d-projection';
import {
	chart3DPieFitArea,
	chart3DPieGeometry,
	chart3DPieInsideLabel,
	chart3DPieLabelOutside,
	chart3DPieLeader,
	chart3DPieOutsideLabel,
	chart3DPiePaintOrder,
	chart3DPieSlices,
	type Chart3DPieGeometry,
	type Chart3DPieSlice,
} from './chart-3d-pie-geometry';
import { shadeChart3DFace } from './chart-3d-shading';
import { strokeAttributes } from './chart-svg-analysis';
import { chartAreaRect } from './chart-svg-appearance';
import { chartPlotRect } from './chart-svg-plot-layout';
import type { ChartSvgOptions } from './chart-svg-text-metrics';
import { draw, measure } from './chart-svg-labels';
import { n, type Rect } from './chart-svg-util';
import type { ChartSeriesView, ChartViewModel } from './chart-view';
import { pieSliceExplosions } from './pie-slice-explosion';

export { chart3DPieGeometry, type Chart3DPieGeometry } from './chart-3d-pie-geometry';

function drawPie3DLabels(
	model: ChartViewModel,
	series: ChartSeriesView,
	slices: readonly Chart3DPieSlice[],
	g: Chart3DPieGeometry,
	out: string[],
	options: ChartSvgOptions,
): void {
	if (!series.labels) return;
	for (const slice of slices) {
		const label = series.labels[slice.index];
		if (!label) continue;
		const m = measure(model, label, undefined, options);
		// A dragged best-fit label (one with a manual layout) is placed outside with a leader.
		const moved = hasManualLayoutFields(label.layout);
		if (!chart3DPieLabelOutside(label.position, moved, slice.sweep)) {
			const at = chart3DPieInsideLabel(slice, g, label.position);
			draw(m, label, at.x, at.y, 'middle', out);
			continue;
		}
		const { rim, x, y } = chart3DPieOutsideLabel(slice, g, m);
		if (label.showLeaderLines !== false && (moved || !options.wordPieLayout)) {
			const auto = { x, y };
			const placed = model.frameSize
				? applyLabelManualLayout(label.layout, model.frameSize, auto)
				: auto;
			const stroke = strokeAttributes(label.leaderLine ?? { color: '#94a3b8', width: 0.75 });
			const points = chart3DPieLeader(
				rim,
				placed,
				{ w: m.w, h: m.h, lines: m.lines.length, baseline: m.baseline },
				!!options.wordPieLayout,
			);
			const [from, to] = [points[0]!, points[points.length - 1]!];
			out.push(
				points.length > 2
					? `<path d="M${points.map((p) => `${n(p.x)},${n(p.y)}`).join(' L')}" fill="none" ${stroke} data-chart-part="leaderLine"/>`
					: `<line x1="${n(from.x)}" y1="${n(from.y)}" x2="${n(to.x)}" y2="${n(to.y)}" ${stroke} data-chart-part="leaderLine"/>`,
			);
		}
		draw(m, label, x, y, 'middle', out);
	}
}

export function chart3DPieSvg(
	model: ChartViewModel,
	area: Rect,
	view: Chart3DViewInput,
	options: ChartSvgOptions,
): string {
	const plot = chartPlotRect(model, area, area, model.frameSize);
	const background = chartAreaRect(model, 'plotArea', plot);
	const series = model.series[0];
	if (!series) return background;
	const manual = hasManualLayoutFields(model.plotLayout) && model.frameSize !== undefined;
	const hasLabels =
		series.labels?.some((label, i) => !!label && (series.values[i] ?? 0) > 0) ?? false;
	const { fractions: explosions, maximum: maxExplosion } = pieSliceExplosions(series);
	const g = chart3DPieGeometry(chart3DPieFitArea(plot, manual, hasLabels), view, maxExplosion);
	// A Word pie's view azimuth rotates the top faces, side walls and label anchors together.
	const azimuth = options.wordPieLayout ? (view.rotY ?? 0) % 360 : 0;
	const slices = chart3DPieSlices(
		g,
		series.values,
		explosions,
		(model.firstSliceAngle ?? 0) + azimuth,
	);
	if (slices.length === 0) return background;
	const filter = series.shadowFilter ? ` filter="${series.shadowFilter}"` : '';
	const out: string[] = [background];
	for (const { slice, part } of chart3DPiePaintOrder(slices, maxExplosion > 0)) {
		const i = slice.index;
		const color = series.pointColors?.[i] ?? series.color;
		const data = `data-chart-series="0" data-chart-point="${i}"${filter}`;
		if (part === 'walls') {
			for (const wall of slice.walls) {
				const fill = shadeChart3DFace(color, wall.face === 'cut' ? 'left' : 'right');
				out.push(
					`<polygon points="${wall.points}" fill="${fill}" stroke="${fill}" stroke-width="0.5" ${data}/>`,
				);
			}
		} else {
			const outline = series.pointStrokes?.[i] ?? series.stroke;
			const stroke = outline ? strokeAttributes(outline) : 'stroke="#FFFFFF" stroke-width="1"';
			out.push(`<path d="${slice.top}" fill="${color}" ${stroke} ${data}/>`);
		}
	}
	drawPie3DLabels(model, series, slices, g, out, options);
	return out.join('');
}
