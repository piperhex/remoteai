// Paints for worksheet shapes: DrawingML colours resolved against the workbook theme, the fill
// (solid, linear and path gradients, preset patterns, pictures, or the colour an `xdr:style`
// reference names) and the outline. Gradients, pattern tiles and picture layout are the shared
// drawingml and chart painters', loaded with the shape effects on first draw (`shape-paint-kit.ts`).
import { shapeColor } from './shape-color';
import { capCompensatedDashArray, dashPatternUnits } from '../../drawingml/dash-pattern';
import {
	resolveThemeEffectStyle,
	resolveThemeFillStyle,
	resolveThemeLineStyle,
} from '../../drawingml/format-scheme';
import { officeFormatScheme } from '../office-format-scheme';
import type { ThemePalette } from '../model';
import type { ShapeNode } from '../model-shapes';
import { loadedXlsxShapePaintKit } from './shape-paint-engine';

export const EMU_PER_PX = 9525;
export { shapeColor, shapeResolvedColor } from './shape-color';

export interface ShapePaint {
	/** `none`, a CSS colour or `url(#id)` into `defs`. */
	fill: string;
	defs: string;
	/**
	 * Fill artwork in the shape's own box (0 0 to width height) that the painter clips to the
	 * outline and draws under it, with `fill` none: rect and shape path gradients and picture
	 * fills, kept free of pattern paint so the PDF writer draws them too.
	 */
	inline?: string;
}

/** Resolves a picture fill's part to a URL and, when known, its pixel size. */
export type ShapePictureSource = (
	partName: string,
	contentType: string,
) => { href: string; width?: number; height?: number } | undefined;

/** What a shape fill needs besides the fill itself. */
export interface ShapeFillContext {
	theme?: ThemePalette | undefined;
	calcPrint?: boolean | undefined;
	/** The shape's box in drawing pixels. */
	width: number;
	height: number;
	/** Pixels per pixel at 100%, for pattern tiles and picture tiles. */
	scale?: number | undefined;
	/** The outline (box coordinates), for `path="shape"` gradients. */
	outline?: string | undefined;
	picture?: ShapePictureSource | undefined;
}

/**
 * The fill of a shape: its own `spPr` fill, else the style's `fillRef` fill (index 0 means no
 * fill, as for a text box), else none.
 */
export function shapeFill(node: ShapeNode, id: string, ctx: ShapeFillContext): ShapePaint {
	const { theme, calcPrint } = ctx;
	const ref = node.style?.fill;
	const fill =
		node.fill ??
		(ref && resolveThemeFillStyle(theme?.formatScheme ?? officeFormatScheme(), ref.idx, ref.color));
	if (fill?.kind === 'none') return { fill: 'none', defs: '' };
	if (fill?.kind === 'solid')
		return { fill: shapeColor(fill.color, theme, calcPrint) ?? 'none', defs: '' };
	// Gradient, pattern and picture painters load the first time a shape is drawn.
	const kit = loadedXlsxShapePaintKit();
	if (kit && fill?.kind === 'gradient' && fill.stops.length >= 2)
		return kit.shapeGradientPaint(id, fill, ctx, node.paths ? 'custom' : node.geometry);
	if (fill?.kind === 'gradient' && fill.stops[0])
		return { fill: shapeColor(fill.stops[0].color, theme, calcPrint) ?? 'none', defs: '' };
	if (fill?.kind === 'pattern')
		return kit
			? kit.shapePatternPaint(id, fill, ctx)
			: { fill: shapeColor(fill.foreground, theme, calcPrint) ?? 'none', defs: '' };
	if (kit && fill?.kind === 'picture')
		return kit.shapePicturePaint(id, node.fillPicture, fill, ctx);
	if (fill) return { fill: 'none', defs: '' };
	return {
		fill: ref && ref.idx > 0 ? (shapeColor(ref.color, theme, calcPrint) ?? 'none') : 'none',
		defs: '',
	};
}

export interface ShapeStroke {
	stroke: string;
	/** Width in pixels at the drawing scale. */
	width: number;
	dash?: string;
	compound?: string;
	alignment?: string;
}

/** The outline: its own `a:ln`, else the style's `lnRef` colour (index 0 means no line). */
export function shapeStroke(
	node: Pick<ShapeNode, 'line' | 'style'>,
	scale: number,
	theme?: ThemePalette,
	calcPrint = false,
): ShapeStroke {
	const ref = node.style?.line;
	const inherited =
		ref && resolveThemeLineStyle(theme?.formatScheme ?? officeFormatScheme(), ref.idx, ref.color);
	const line = { ...inherited, ...node.line };
	let stroke = 'none';
	if (line?.fill?.kind === 'solid')
		stroke = shapeColor(line.fill.color, theme, calcPrint) ?? 'none';
	else if (line?.fill?.kind === 'gradient' && line.fill.stops[0])
		stroke = shapeColor(line.fill.stops[0].color, theme, calcPrint) ?? 'none';
	else if (!line?.fill && ref && ref.idx > 0)
		stroke = shapeColor(ref.color, theme, calcPrint) ?? 'none';
	const emu = line.widthEmu ?? 12700;
	// A hundredth of a millimeter is 360 EMUs on Calc's drawing device.
	const width = calcPrint
		? (Math.max(1, Math.round((emu * scale) / 360)) * 360) / EMU_PER_PX
		: Math.max(0.5, (emu / EMU_PER_PX) * scale);
	const dash = dashPatternUnits(line?.dash);
	return {
		stroke,
		width,
		...(line.compound && { compound: line.compound }),
		...(line.alignment && { alignment: line.alignment }),
		...(dash ? { dash: capCompensatedDashArray(dash, width) } : {}),
	};
}

/** The effects a shape draws: its own `a:effectLst`, else its style's `effectRef` effects. */
export function shapeEffects(
	node: Pick<ShapeNode, 'shadow' | 'effects' | 'style' | 'hasExplicitEffects'>,
	theme?: ThemePalette,
) {
	const ref = node.style?.effect;
	if (node.effects || node.shadow || node.hasExplicitEffects || !ref)
		return node.effects ?? (node.shadow ? [node.shadow] : []);
	return (
		resolveThemeEffectStyle(theme?.formatScheme ?? officeFormatScheme(), ref.idx, ref.color)
			?.effects ?? []
	);
}

/** The outer shadow of a shape or picture (a picture's `effects` are its colour adjustments). */
export function shapeShadow(
	node: Pick<ShapeNode, 'shadow' | 'style' | 'hasExplicitEffects'>,
	theme?: ThemePalette,
) {
	if (node.shadow || node.hasExplicitEffects || !node.style?.effect) return node.shadow;
	const outer = shapeEffects({ style: node.style }, theme).find(
		(effect) => effect.kind === 'outerShadow',
	);
	return outer?.kind === 'outerShadow' ? outer : undefined;
}
