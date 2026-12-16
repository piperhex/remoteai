// Chart style and colour edits. The built-in style id is `c:style` (1..48) or Office's `c14:style`
// (101..148) with its `c:style` fallback, as xlsx writes it. A colour style (Change Colors) lives in
// its own part (`colorsN.xml`), not in the chart part: `applyChartColorPalette` recolours the series
// that still show the old palette's colours, keeping custom fills, as Excel's ChartColor does (lifted
// from xlsx `edit/chart-colors.ts`); the caller records the new palette id in the colour style part.
import type { DrawingColor, DrawingFill } from '../../drawingml/types';
import { chartPaletteSeriesColorChoice, findChartColorPalette } from '../color-palettes';
import { chartCachePointCount } from '../data-cache';
import { chartPointSlots } from '../point-limit';
import { chartStylePresetOfColors, findChartStylePreset } from '../style-presets';
import type { ChartSpace } from '../model';
import type { ChartShapeProperties } from '../model-series';
import { chartSeriesEntries, editChartSpace } from './draft';
import { recolorPaletteGradient, sameDrawingColor } from './paint';

/** Sets the built-in chart style: 1..48 (`c:style`) or 101..148 (`c14:style` with its fallback). */
export function setChartStyle(space: ChartSpace, id: number): ChartSpace {
	const legacy = Number.isInteger(id) && id >= 1 && id <= 48;
	const modern = Number.isInteger(id) && id >= 101 && id <= 148;
	if (!legacy && !modern) throw new RangeError('Chart style must be 1..48 or 101..148');
	return editChartSpace(space, (draft) => {
		if (modern) {
			draft.c14Style = id;
			draft.style = id - 100;
		} else {
			delete draft.c14Style;
			draft.style = id;
		}
	});
}

function recolorFill(fill: DrawingFill | undefined, previous: DrawingColor, next: DrawingColor) {
	if (fill?.kind === 'solid')
		return sameDrawingColor(fill.color, previous)
			? { kind: 'solid' as const, color: structuredClone(next) }
			: fill;
	return recolorPaletteGradient(fill, previous, next);
}

function recolorShape(
	shape: ChartShapeProperties | undefined,
	previous: DrawingColor,
	next: DrawingColor,
): void {
	if (!shape) return;
	const fill = recolorFill(shape.fill, previous, next);
	if (fill) shape.fill = fill;
	const line = shape.line && recolorFill(shape.line.fill, previous, next);
	if (shape.line && line) shape.line.fill = line;
}

/**
 * Recolours from palette `from` to palette `to` (`chart/color-palettes`): every series, marker and
 * point paint that still is the old palette's colour for its position takes the new one; custom
 * colours stay. Pie and doughnut charts that vary colours by point recolour each point.
 */
export function applyChartColorPalette(space: ChartSpace, from: number, to: number): ChartSpace {
	const previous = findChartColorPalette(from);
	const next = findChartColorPalette(to);
	if (!next) throw new RangeError(`No chart colour palette ${to}`);
	if (!previous) return space;
	return editChartSpace(space, (draft) => {
		const entries = chartSeriesEntries(draft);
		entries.forEach(({ group, series }, index) => {
			const count = entries.length;
			const old = chartPaletteSeriesColorChoice(previous, index, count);
			const choice = chartPaletteSeriesColorChoice(next, index, count);
			recolorShape(series.spPr, old, choice);
			recolorShape(series.marker?.spPr, old, choice);
			const radial =
				(group.kind === 'pie' || group.kind === 'doughnut') && group.varyColors !== false;
			const points = chartCachePointCount(series.values?.cache);
			for (const point of series.dataPoints) {
				const at = point.index ?? 0;
				recolorShape(
					point.spPr,
					radial ? chartPaletteSeriesColorChoice(previous, at, points) : old,
					radial ? chartPaletteSeriesColorChoice(next, at, points) : choice,
				);
				recolorShape(point.marker?.spPr, old, choice);
			}
		});
	});
}

const srgb = (hex: string): DrawingColor => ({
	kind: 'srgb',
	value: hex.replace('#', '').toUpperCase(),
	transforms: [],
});

const LINE_KINDS = new Set(['line', 'scatter', 'radar']);

function paintShape(shape: ChartShapeProperties | undefined, color: DrawingColor, line: boolean) {
	const next: ChartShapeProperties = shape ?? {};
	if (line) next.line = { ...next.line, fill: { kind: 'solid', color } };
	else next.fill = { kind: 'solid', color };
	return next;
}

/**
 * Applies a curated Chart Styles preset (`chart/style-presets`): mirrors its built-in style onto
 * `c:style` and pins each series' preset colour (line-like charts on the outline), clearing the
 * series' point and marker fill overrides so nothing shadows the new colours. Pie and doughnut
 * charts that vary colours by point take the preset per point. Semantics: PowerPoint's Chart
 * Styles quick action as this repository's PowerPoint editor applies it.
 */
export function applyChartStylePreset(space: ChartSpace, id: string): ChartSpace {
	const preset = findChartStylePreset(id);
	if (!preset) throw new RangeError(`No chart style preset ${id}`);
	const colors = preset.colors();
	const styled = setChartStyle(space, preset.styleId);
	return editChartSpace(styled, (draft) => {
		chartSeriesEntries(draft).forEach(({ group, series }, index) => {
			const radial =
				(group.kind === 'pie' || group.kind === 'doughnut') && group.varyColors !== false;
			if (radial) {
				const cache = series.values?.cache;
				const points = new Map(series.dataPoints.map((point) => [point.index ?? 0, point]));
				for (const at of cache ? chartPointSlots(cache) : []) {
					const point = points.get(at) ?? { index: at };
					point.spPr = paintShape(point.spPr, srgb(colors[at % colors.length]!), false);
					points.set(at, point);
				}
				series.dataPoints = [...points.values()].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
				return;
			}
			const line = LINE_KINDS.has(group.kind);
			series.spPr = paintShape(series.spPr, srgb(colors[index % colors.length]!), line);
			if (series.marker?.spPr) delete series.marker.spPr.fill;
			for (const point of series.dataPoints) {
				if (point.spPr) delete point.spPr.fill;
				if (point.marker?.spPr) delete point.marker.spPr.fill;
			}
		});
	});
}

const srgbHex = (fill: DrawingFill | undefined): string | undefined =>
	fill?.kind === 'solid' && fill.color.kind === 'srgb' ? `#${fill.color.value}` : undefined;

/**
 * The Chart Styles preset whose colours the chart shows (as `applyChartStylePreset` pins them: per
 * series, on the outline of line-like charts, per point of a pie that varies colours), or
 * `undefined` when none matches.
 */
export function chartSpaceStylePreset(space: ChartSpace): string | undefined {
	const entries = chartSeriesEntries(space);
	const first = entries[0];
	if (!first) return undefined;
	const radial =
		(first.group.kind === 'pie' || first.group.kind === 'doughnut') &&
		first.group.varyColors !== false;
	const colors = radial
		? [...first.series.dataPoints]
				.sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
				.map((point) => srgbHex(point.spPr?.fill))
		: entries.map(({ group, series }) =>
				srgbHex(LINE_KINDS.has(group.kind) ? series.spPr?.line?.fill : series.spPr?.fill),
			);
	return chartStylePresetOfColors(colors)?.id;
}
