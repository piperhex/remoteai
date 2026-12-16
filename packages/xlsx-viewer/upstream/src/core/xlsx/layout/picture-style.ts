import { getCompoundLineOffsets, getCompoundLineWidths } from '../../drawingml/compound-line';
import type { ImageObject, ThemePalette } from '../model';
import { pictureFramePath } from './picture-frame';
import { paintShapeEffects } from './shape-effects';
import { shapeEffects, shapeStroke, type ShapeStroke } from './shape-paint';
import { escapeSvg } from './svg-escape';

/** A preset evaluated at the outer or inner strand's box, with no scaling of the pen. */
function outline(picture: ImageObject, w: number, h: number, offset = 0) {
	const width = Math.max(0, w + offset * 2);
	const height = Math.max(0, h + offset * 2);
	const path = pictureFramePath(picture, width, height);
	return path
		? `<path d="${escapeSvg(path)}" transform="translate(${-offset} ${-offset})"/>`
		: `<rect x="${-offset}" y="${-offset}" width="${width}" height="${height}"/>`;
}

function border(picture: ImageObject, w: number, h: number, pen: ShapeStroke) {
	if (pen.stroke === 'none') return '';
	const widths = getCompoundLineWidths(pen.compound, pen.width);
	const offsets = getCompoundLineOffsets(pen.compound, pen.width);
	// Excel 16 places its compound picture frames entirely outside the image.
	// The outermost band is first. Gaps expose the background, not a white pen.
	const centre = ((pen.alignment === 'in' ? -1 : 1) * pen.width) / 2;
	const dash = pen.dash ? ` stroke-dasharray="${escapeSvg(pen.dash)}"` : '';
	return widths
		.map(
			(width, i) =>
				`<g fill="none" stroke="${escapeSvg(pen.stroke)}" stroke-width="${width}"${dash}>${outline(picture, w, h, centre - offsets[i]!)}</g>`,
		)
		.join('');
}

/** A picture in its own box. The worksheet supplies the blip paint, including any
 * asynchronous colour adjustments. Both copies refer to that one live source. */
export function pictureStyleSvg(
	picture: ImageObject,
	box: { w: number; h: number },
	scale: number,
	theme: ThemePalette | undefined,
	prefix: string,
): string {
	const id = prefix.replace(/[^A-Za-z0-9_-]/g, '_');
	const { w, h } = box;
	const effects = shapeEffects(
		{
			...(picture.style && { style: picture.style }),
			...(picture.frameEffects && { effects: picture.frameEffects }),
			...(picture.shadow && { shadow: picture.shadow }),
			...(picture.hasExplicitEffects && { hasExplicitEffects: true }),
		},
		theme,
	);
	const defs = [`<clipPath id="${id}clip">${outline(picture, w, h)}</clipPath>`];
	const bounds = { x: 0, y: 0, w, h };
	const image = paintShapeEffects(
		`<g clip-path="url(#${id}clip)"><g data-picture-art=""/></g>`,
		bounds,
		effects.filter((effect) => effect.kind !== 'reflection'),
		id,
		scale,
		theme,
		defs,
		true,
	);
	defs.push(
		`<g id="${id}face">${image}${border(picture, w, h, shapeStroke(picture, scale, theme))}</g>`,
	);
	const body = paintShapeEffects(
		`<use href="#${id}face"/>`,
		bounds,
		effects.filter((effect) => effect.kind === 'reflection'),
		id,
		scale,
		theme,
		defs,
	);
	return `<g><defs>${defs.join('')}</defs>${body}</g>`;
}
