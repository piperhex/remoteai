import type { ChartViewModel } from './chart-view';
import { chartRichTitleSvg } from './chart-svg-title-text';
import type { ChartSvgOptions } from './chart-svg-text-metrics';
import { n, type Rect } from './chart-svg-util';
import { hasManualLayoutFields, resolveManualLayoutRect } from '../manual-layout';

/** Reserve a band outside the tick labels for each non-overlay cartesian axis title. */
export function chartAxisTitlesSvg(
	model: ChartViewModel,
	area: Rect,
	frame: { width: number; height: number },
	options: ChartSvgOptions,
) {
	const plot = { ...area };
	const markup: string[] = [];
	let categoryTitleReserve = 0;
	const axes = [
		[model.axes?.category, model.horizontal ? 'l' : 'b'],
		[model.axes?.value, model.horizontal ? 'b' : 'l'],
		[model.axes?.secondary, 'r'],
	] as const;
	for (const [axis, fallback] of axes) {
		if (!axis?.title || axis.source.deleted) continue;
		const position = axis.source.position;
		const side =
			position === 'l' || position === 'r' || position === 'b' || position === 't'
				? position
				: fallback;
		const vertical = side === 'l' || side === 'r';
		const length = vertical ? plot.h : plot.w;
		const depth = vertical ? plot.w : plot.h;
		if (length <= 16 || depth <= 4) continue;
		const wrapLength = options.wordAxisTitleLayout
			? vertical
				? frame.height
				: frame.width
			: length;
		const box = chartRichTitleSvg(axis.title, length, options, depth, 'axisTitle', wrapLength);
		if (!box) continue;
		const outsideMargin = options.wordAxisTitleLayout && side === 'b' ? 12 : 0;
		const band = Math.min(depth - 4, box.height + outsideMargin);
		let x = side === 'r' ? plot.x + plot.w : plot.x;
		let y = side === 'l' ? plot.y + length : side === 'b' ? plot.y + plot.h - band : plot.y;
		const rotation = side === 'l' ? -90 : side === 'r' ? 90 : 0;
		const layout = axis.source.title?.layout;
		if (hasManualLayoutFields(layout)) {
			// Manual positions describe the physical chart frame, after rotating the title box.
			const b = box.bounds;
			const automatic = {
				x: x + (rotation === -90 ? b.y : rotation === 90 ? -b.y - b.height : b.x),
				y: y + (rotation === -90 ? -b.x - b.width : rotation === 90 ? b.x : b.y),
				width: vertical ? b.height : b.width,
				height: vertical ? b.width : b.height,
			};
			const manual = resolveManualLayoutRect(layout, frame, automatic);
			if (manual) {
				x += manual.x - automatic.x;
				y += manual.y - automatic.y;
			}
		}
		const transform = `translate(${n(x)} ${n(y)})${rotation ? ` rotate(${rotation})` : ''}`;
		markup.push(`<g data-chart-axis-title="${side}" transform="${transform}">${box.markup}</g>`);
		if (axis.source.title?.overlay) continue;
		// The Word column plot adds 6 pt to the measured title box, without its minimum paint height.
		if (options.wordAxisTitleLayout && side === 'b' && axis === model.axes?.category)
			categoryTitleReserve = box.bounds.height + 8;
		if (vertical) plot.w -= band;
		else plot.h -= band;
		if (side === 'l') plot.x += band;
		if (side === 't') plot.y += band;
	}
	return { plot, markup: markup.join(''), categoryTitleReserve };
}
