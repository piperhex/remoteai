// A shape's preset pattern fill as a tile the PDF writer can paint (`data-office-pattern`).
import { getPatternTile } from '../../drawingml/preset-pattern-tile';
import type { DrawingFill } from '../../drawingml/types';
import { escapeAttr } from '../write/xml-out';
import { shapeColor } from './shape-color';
import type { ShapeFillContext, ShapePaint } from './shape-paint';

export function shapePatternPaint(
	id: string,
	fill: Extract<DrawingFill, { kind: 'pattern' }>,
	ctx: ShapeFillContext,
): ShapePaint {
	const foreground = shapeColor(fill.foreground, ctx.theme, ctx.calcPrint) ?? '#000000';
	const background = shapeColor(fill.background, ctx.theme, ctx.calcPrint) ?? '#ffffff';
	const tile = getPatternTile(fill.preset, foreground, background);
	if (!tile) return { fill: foreground, defs: '' };
	const scale = ctx.scale ?? 1;
	const transform =
		scale === 1 ? '' : ` patternTransform="scale(${Math.round(scale * 1000) / 1000})"`;
	return {
		fill: `url(#${id})`,
		defs: `<pattern id="${escapeAttr(id)}" width="${tile.w}" height="${tile.h}" patternUnits="userSpaceOnUse"${transform} data-office-pattern="">${tile.inner}</pattern>`,
	};
}
