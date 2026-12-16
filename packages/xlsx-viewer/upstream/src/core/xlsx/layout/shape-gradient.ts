// Gradient fills of worksheet shapes through the shared Office gradient painters: linear and
// `path="circle"` gradients as SVG gradients (`drawingml/gradient-definition`), `path="rect"` as
// the exact rectangular field (`rect-path-gradient`) and `path="shape"` as the outline scaled
// about the focus (`shape-path-gradient`), both drawn inline so the PDF writer keeps them vector.
import { buildChartGradientDef, resolveChartGradient } from '../../drawingml/gradient-definition';
import { chartGradientMarkup } from '../../drawingml/gradient-markup';
import { buildRectPathGradientExactSvg } from '../../drawingml/rect-path-gradient';
import {
	buildOutlinePathGradientSvg,
	shapePathGradientField,
} from '../../drawingml/shape-path-gradient';
import type { DrawingFill } from '../../drawingml/types';
import { sigmaGradientStops } from '../../color/sigma-gradient-stops';
import { shapeResolvedColor } from './shape-color';
import type { ShapeFillContext, ShapePaint } from './shape-paint';

const at = (v: number) => Math.round(v * 1000) / 1000;

/** Ids inside an inline SVG fragment are local: give them the shape's prefix. */
function prefixIds(markup: string, prefix: string): string {
	return markup
		.replace(/\bid="([^"]+)"/g, (_, id: string) => `id="${prefix}-${id}"`)
		.replace(/url\(#([^)]+)\)/g, (_, id: string) => `url(#${prefix}-${id})`)
		.replace(/href="#([^"]+)"/g, (_, id: string) => `href="#${prefix}-${id}"`);
}

/** The body of a standalone gradient SVG, stretched over the shape's box. */
function placed(markup: string, width: number, height: number, prefix: string): string {
	const viewBox = /viewBox="([^"]+)"/.exec(markup)?.[1] ?? '0 0 100 100';
	const body = prefixIds(markup, prefix)
		.replace(/^<svg\b[^>]*>/, '')
		.replace(/<\/svg>$/, '');
	return `<svg x="0" y="0" width="${at(width)}" height="${at(height)}" viewBox="${viewBox}" preserveAspectRatio="none" overflow="hidden">${body}</svg>`;
}

export function shapeGradientPaint(
	id: string,
	fill: Extract<DrawingFill, { kind: 'gradient' }>,
	ctx: ShapeFillContext,
	preset: string,
): ShapePaint {
	const resolved = resolveChartGradient(
		{
			...fill,
			// Without `a:lin` or `a:path` the gradient runs top to bottom.
			...(fill.path || fill.angle !== undefined ? {} : { angle: 90 }),
		},
		(color) => shapeResolvedColor(color, ctx.theme, ctx.calcPrint),
	);
	const authored = resolved.stops.map((stop) => ({
		offset: stop.position / 100,
		color: stop.color,
		...(stop.opacity === undefined || stop.opacity === 1 ? {} : { opacity: stop.opacity }),
	}));
	// Office blends an opaque two-stop path gradient along its sigma curve, as for charts.
	const curved =
		resolved.interpolation === 'sigma-gamma22' ? sigmaGradientStops(authored) : undefined;
	const stops = (curved ?? authored).map((stop) => ({
		position: stop.offset * 100,
		color: stop.color,
		...(stop.opacity === undefined || stop.opacity === 1 ? {} : { opacity: stop.opacity }),
	}));
	const field = fill.path === 'shape' ? shapePathGradientField(preset) : undefined;
	if (fill.path === 'rect' || (fill.path === 'shape' && (preset === 'rect' || field === 'legacy')))
		return {
			fill: 'none',
			defs: '',
			inline: placed(
				buildRectPathGradientExactSvg(stops, resolved.focalPoint, fill.fillToRect),
				ctx.width,
				ctx.height,
				id,
			),
		};
	if (field === 'outline' && ctx.outline) {
		const focus = resolved.focalPoint ?? { x: 0.5, y: 0.5 };
		const markup = buildOutlinePathGradientSvg(
			stops,
			ctx.outline,
			ctx.width,
			ctx.height,
			focus.x,
			focus.y,
		);
		if (markup)
			return { fill: 'none', defs: '', inline: placed(markup, ctx.width, ctx.height, id) };
	}
	const def = buildChartGradientDef(id, fill.path ? { ...resolved, path: 'circle' } : resolved, {
		width: ctx.width,
		height: ctx.height,
	});
	if (def.kind === 'rectPath') return { fill: 'none', defs: '' };
	return { fill: `url(#${id})`, defs: chartGradientMarkup(def) };
}
