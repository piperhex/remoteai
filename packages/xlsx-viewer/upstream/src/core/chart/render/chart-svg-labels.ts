import { applyLabelManualLayout, type ChartFrameSize } from '../manual-layout';
import { wrapStyledRuns } from '../../text/wrap-styled-runs';
// Paints the data labels of a chart view model over its marks. Each painter that draws marks
// (bars, lines, scatter points, pie slices, radar vertices) records where they are and hands the
// records here, so the labels land on top of every series and follow the placement Office uses for
// `c:dLblPos`.
import { chartTextStyleAttributes } from './chart-svg-appearance';
import { text, textWidth } from './chart-svg-util';
import {
	chartFontMetrics,
	chartTextWidth,
	fitChartText,
	type ChartSvgOptions,
} from './chart-svg-text-metrics';
import type { ChartSeriesView, ChartViewModel } from './chart-view';
import type { ChartLabelView } from './chart-view-labels';

/** Space between a mark and an outside label. */
const GAP = 3;
/** Line spacing of a multi-line label, as a multiple of the font size. */
const LINE = 1.2;
const NAMED_COLORS = /^(black|blue|cyan|green|magenta|red|white|yellow)$/iu;

type Anchor = 'start' | 'middle' | 'end';

export interface Measured {
	frame?: ChartFrameSize;
	lines: string[];
	size: number;
	w: number;
	h: number;
	attrs: ReturnType<typeof chartTextStyleAttributes>;
	baseline: number;
}

export function measure(
	model: ChartViewModel,
	label: ChartLabelView,
	maxWidth?: number,
	options?: ChartSvgOptions,
	maxHeight?: number,
): Measured {
	const attrs = chartTextStyleAttributes({ ...model.appearance?.dataLabel, ...label.textStyle });
	const size = attrs.size ?? 10;
	const width = (line: string) =>
		options ? chartTextWidth(line, attrs, options) : textWidth(line, size);
	const metrics = options && chartFontMetrics(attrs, options);
	const lineAdvance = metrics ? metrics.ascent + metrics.descent : size * LINE;
	const lines =
		maxWidth === undefined
			? label.text.split('\n')
			: wrapStyledRuns([{ text: label.text }], maxWidth, width, {
					breakWords: true,
				}).map((runs) => runs.map((run) => run.text).join(''));
	if (maxHeight !== undefined) {
		// SVG frame dimensions can be rounded to whole CSS pixels by the host.
		const count = Math.max(1, Math.floor((maxHeight + 0.5) / lineAdvance));
		if (lines.length > count) {
			lines.length = count;
			if (label.textBox?.verticalOverflow === 'ellipsis') {
				const last = `${lines[count - 1]} …`;
				lines[count - 1] =
					maxWidth === undefined || width(last) <= maxWidth
						? last
						: fitChartText(last, maxWidth, attrs, options ?? {});
			}
		}
	}
	return {
		...(model.frameSize ? { frame: model.frameSize } : {}),
		lines,
		size,
		w: Math.max(...lines.map(width)),
		h: lines.length * lineAdvance,
		baseline: metrics?.ascent ?? size * (LINE / 2 + 0.35),
		attrs,
	};
}

/** One label with its text block centred vertically on `y`, aligned at `x` by `anchor`. */
export function draw(
	m: Measured,
	label: ChartLabelView,
	x: number,
	y: number,
	anchor: Anchor,
	out: string[],
): void {
	if (m.frame) ({ x, y } = applyLabelManualLayout(label.layout, m.frame, { x, y }));
	const fill =
		label.color && NAMED_COLORS.test(label.color) ? label.color.toLowerCase() : undefined;
	m.lines.forEach((line, k) => {
		const lineY = y - m.h / 2 + (k * m.h) / m.lines.length + m.baseline;
		out.push(text(x, lineY, line, { ...m.attrs, ...(fill ? { fill } : {}), anchor }));
	});
}

/** A bar or column as drawn: its box and the sign of its value (which end is the "end"). */
export interface BarMark {
	series: ChartSeriesView;
	index: number;
	x: number;
	y: number;
	w: number;
	h: number;
	negative: boolean;
}

/** Labels of bars and columns: `ctr`, `inEnd`, `inBase`, `outEnd`; clustered bars default to `outEnd`. */
export function barLabels(model: ChartViewModel, marks: readonly BarMark[], out: string[]): void {
	const stacked = model.grouping === 'stacked' || model.grouping === 'percentStacked';
	for (const mark of marks) {
		const label = mark.series.labels?.[mark.index];
		if (!label) continue;
		const m = measure(model, label);
		let position = label.position ?? (stacked ? 'ctr' : 'outEnd');
		if (stacked && position === 'outEnd') position = 'ctr';
		const cx = mark.x + mark.w / 2;
		const cy = mark.y + mark.h / 2;
		if (model.horizontal) {
			// The end of a horizontal bar is its right edge (its left edge for a negative value).
			const end = mark.negative ? mark.x : mark.x + mark.w;
			const base = mark.negative ? mark.x + mark.w : mark.x;
			const dir = mark.negative ? -1 : 1;
			const side = (at: number, outward: boolean): [number, Anchor] => [
				at + (outward ? dir : -dir) * GAP,
				(outward ? dir : -dir) > 0 ? 'start' : 'end',
			];
			const [x, anchor]: [number, Anchor] =
				position === 'ctr'
					? [cx, 'middle']
					: position === 'inEnd'
						? side(end, false)
						: position === 'inBase'
							? side(base, true)
							: side(end, true);
			draw(m, label, x, cy, anchor, out);
			continue;
		}
		const top = mark.negative ? mark.y + mark.h : mark.y;
		const bottom = mark.negative ? mark.y : mark.y + mark.h;
		const dir = mark.negative ? 1 : -1;
		const y =
			position === 'ctr'
				? cy
				: position === 'inEnd'
					? top - dir * (GAP + m.h / 2)
					: position === 'inBase'
						? bottom + dir * (GAP + m.h / 2)
						: top + dir * (GAP + m.h / 2);
		draw(m, label, cx, y, 'middle', out);
	}
}

/** A plotted point: a line or scatter vertex, a bubble (with its radius), an area segment centre. */
export interface PointMark {
	series: ChartSeriesView;
	index: number;
	x: number;
	y: number;
	radius: number;
}

/** Labels of points: `r` (the default), `l`, `t`, `b` and `ctr`; areas label at the point. */
export function pointLabels(
	model: ChartViewModel,
	marks: readonly PointMark[],
	out: string[],
): void {
	for (const mark of marks) {
		const label = mark.series.labels?.[mark.index];
		if (!label) continue;
		const m = measure(model, label);
		const reach = mark.radius + GAP;
		switch (model.type === 'area' ? 'ctr' : (label.position ?? 'r')) {
			case 'ctr':
				draw(m, label, mark.x, mark.y, 'middle', out);
				break;
			case 't':
				draw(m, label, mark.x, mark.y - reach - m.h / 2, 'middle', out);
				break;
			case 'b':
				draw(m, label, mark.x, mark.y + reach + m.h / 2, 'middle', out);
				break;
			case 'l':
				draw(m, label, mark.x - reach, mark.y, 'end', out);
				break;
			default:
				draw(m, label, mark.x + reach, mark.y, 'start', out);
		}
	}
}

/** Whether any label of the model sits outside the plot (so a pie must leave room for it). */
export function hasOutsideLabels(model: ChartViewModel): boolean {
	return model.series.some((s) =>
		s.labels?.some(
			(l) => l !== undefined && ['bestFit', 'outEnd'].includes(l.position ?? 'bestFit'),
		),
	);
}
