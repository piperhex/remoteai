import type { ChartViewModel } from './chart-view';
import type { Frame } from './chart-svg-cartesian';
import { rect, n } from './chart-svg-util';
import { barLayout } from './chart-spacing';
import { buildChartGradientDef } from '../gradient-definition';
import { chartGradientMarkup } from '../gradient-markup';
import { barLabels, type BarMark } from './chart-svg-labels';
import { chartPicturePattern } from './chart-picture-paint';
import { strokeAttributes } from './chart-svg-analysis';

export function bars(
	model: ChartViewModel,
	frame: Frame,
	out: string[],
	values: (number | null)[][],
): void {
	const stacked = model.grouping === 'stacked' || model.grouping === 'percentStacked';
	const { barSize, offset: barOffset } = barLayout(model, frame.bandSize);
	const base = frame.value(0);
	const pos = new Array<number>(model.categories.length).fill(0);
	const neg = new Array<number>(model.categories.length).fill(0);
	const marks: BarMark[] = [];
	model.series.forEach((s, si) => {
		const stroke =
			s.stroke && s.stroke.width > 0 && s.stroke.color !== 'none'
				? strokeAttributes(s.stroke)
				: undefined;
		values[si]?.forEach((v, i) => {
			if (v === null || i >= model.categories.length || (frame.order && !frame.order.includes(i)))
				return;
			let from = 0;
			let to = v;
			if (stacked) {
				const acc = v >= 0 ? pos : neg;
				from = acc[i] ?? 0;
				to = from + v;
				acc[i] = to;
			}
			const a = stacked ? frame.value(from) : base;
			const b = frame.value(to);
			const offset = barOffset(si);
			const center = frame.band(i);
			const width = model.horizontal ? Math.abs(b - a) : barSize;
			const height = model.horizontal ? barSize : Math.abs(b - a);
			let color = s.pointColors?.[i] ?? s.color;
			const gradient =
				s.pointGradients?.[i] ?? (s.pointColors?.[i] === undefined ? s.gradient : undefined);
			if (gradient && (gradient.path === 'circle' || gradient.path === 'shape')) {
				const baseId = color.match(/^url\(#(.+)\)$/)?.[1];
				if (baseId) {
					const id = baseId.replace(/(-s\d+(?:-p\d+)?)$/, `-mark${i}$1`);
					const def = buildChartGradientDef(id, gradient, {
						width: Number(n(width)),
						height: Number(n(height)),
						shape: 'rect',
					});
					out.push(`<defs>${chartGradientMarkup(def)}</defs>`);
					color = `url(#${id})`;
				}
			}
			out.push(`<g data-chart-series="${s.sourceIndex ?? si}" data-chart-point="${i}">`);
			const box = model.horizontal
				? { x: Math.min(a, b), y: center + offset, w: Math.abs(b - a), h: barSize }
				: { x: center + offset, y: Math.min(a, b), w: barSize, h: Math.abs(b - a) };
			// A stacked or tiled picture is laid out along this bar, from its base.
			const picture =
				s.pointPictures?.[i] ?? (s.pointColors?.[i] === undefined ? s.picture : undefined);
			const baseId = picture && picture.mode !== 'stretch' && color.match(/^url\(#(.+)\)$/)?.[1];
			if (picture && baseId) {
				const id = `${baseId}-mark${i}`;
				// `a` is the bar's base on the value axis, `b` its end.
				const from = model.horizontal ? (b < a ? 'right' : 'left') : b > a ? 'top' : 'bottom';
				// `stackScale`: one picture per `stackUnit` value-axis units.
				const unitLength = picture.stackUnit
					? Math.abs(frame.value(picture.stackUnit) - frame.value(0))
					: undefined;
				out.push(
					`<defs>${chartPicturePattern(id, picture, { ...box, from, ...(unitLength ? { unitLength } : {}) })}</defs>`,
				);
				color = `url(#${id})`;
			}
			const bar = rect(box.x, box.y, box.w, box.h, color, s.shadowFilter);
			out.push(stroke ? bar.replace('/>', () => ` ${stroke}/>`) : bar);
			out.push('</g>');
			marks.push({ series: s, index: i, ...box, negative: v < 0 });
		});
	});
	barLabels(model, marks, out);
}
