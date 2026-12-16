import type { Fill, ThemePalette } from '../model';
import { buildRectPathGradientExactSvg } from '../../drawingml/rect-path-gradient';
import { resolveColor } from './colors';
import { svgUrl } from './fill-tiles';
import type { CellGradient, FillView } from './types';

const fraction = (n = 0) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);
const round = (n: number) => Math.round(n * 100) / 100;
function pathImage(stops: CellGradient['stops'], path: NonNullable<CellGradient['path']>) {
	const svg = buildRectPathGradientExactSvg(
		stops.map(({ position, color }) => ({ position: position * 100, color })),
		undefined,
		{ l: path.left, t: path.top, r: 1 - path.right, b: 1 - path.bottom },
	);
	return svgUrl(svg.replace('<svg ', '<svg width="100%" height="100%" '));
}

export function cellGradient(
	fill: Extract<Fill, { type: 'gradient' }>,
	theme: ThemePalette,
): FillView | undefined {
	const stops = fill.stops
		.map(({ color, position }) => ({
			position: fraction(position),
			color: resolveColor(color, theme) ?? '#FFFFFF',
		}))
		.sort((a, b) => a.position - b.position);
	if (!stops.length) return;
	const degree = Number.isFinite(fill.degree) ? fill.degree! : 0;
	const paint: CellGradient = { stops, degree };
	if (fill.gradient === 'path') {
		const x1 = fraction(fill.left),
			x2 = fraction(fill.right);
		const y1 = fraction(fill.top),
			y2 = fraction(fill.bottom);
		paint.path = {
			left: Math.min(x1, x2),
			right: Math.max(x1, x2),
			top: Math.min(y1, y2),
			bottom: Math.max(y1, y2),
		};
		return { gradient: pathImage(stops, paint.path), paint };
	}
	const colors = stops.map(({ color, position }) => `${color} ${round(position * 100)}%`);
	if (colors.length === 1) colors.push(colors[0]!);
	return {
		gradient: `linear-gradient(${round((degree + 90) % 360)}deg, ${colors.join(', ')})`,
		paint,
	};
}
