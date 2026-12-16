// Picture fills (`a:blipFill`) of worksheet shapes, laid out by the shared chart picture painter
// (`chart/render/chart-picture-paint`): stretched over the fill rectangle or tiled, cropped by
// `a:srcRect`, with `a:alphaModFix` transparency. The host resolves the part to a URL.
import {
	chartPictureInline,
	chartPicturePaint,
	chartPicturePattern,
} from '../../chart/render/chart-picture-paint';
import type { DrawingFill } from '../../drawingml/types';
import type { ShapeNode } from '../model-shapes';
import type { ShapeFillContext, ShapePaint } from './shape-paint';

export function shapePicturePaint(
	id: string,
	part: ShapeNode['fillPicture'],
	fill: Extract<DrawingFill, { kind: 'picture' }>,
	ctx: ShapeFillContext,
): ShapePaint {
	const source = part && ctx.picture?.(part.partName, part.contentType);
	const paint = source && chartPicturePaint(fill, () => source.href);
	if (!source || !paint) return { fill: 'none', defs: '' };
	const scale = ctx.scale ?? 1;
	if (paint.tile) {
		const crop = paint.crop;
		if (source.width && source.height) {
			paint.width = source.width * (crop ? 1 - crop.l - crop.r : 1);
			paint.height = source.height * (crop ? 1 - crop.t - crop.b : 1);
		}
		paint.width *= scale;
		paint.height *= scale;
		paint.tile = {
			...paint.tile,
			offsetX: paint.tile.offsetX * scale,
			offsetY: paint.tile.offsetY * scale,
		};
	}
	const box = { x: 0, y: 0, w: ctx.width, h: ctx.height };
	const inline = chartPictureInline(paint, box);
	if (inline !== undefined) return { fill: 'none', defs: '', inline };
	return { fill: `url(#${id})`, defs: chartPicturePattern(id, paint, box) };
}
