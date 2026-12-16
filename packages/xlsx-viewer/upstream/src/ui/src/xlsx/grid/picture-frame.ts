import { resolveDrawingOuterShadow } from 'ooxml-core/drawingml';
import {
	drawingSchemeColors,
	currentXlsxShapePaintKit,
	pictureFramePath,
	shapeShadow,
	shapeStroke,
	type ImageObject,
	type ThemePalette,
} from 'ooxml-core/xlsx';
import { h, svgNode } from './dom';
import { pictureSvg } from '../../picture-view';

let serial = 0;

/** An authored empty effect list overrides the theme. Ordinary pictures stay on
 * the lightweight image path, without downloading the SVG paint engine. */
export function pictureNeedsStyleSvg(picture: ImageObject): boolean {
	return !!(
		picture.frameEffects?.some((effect) => effect.kind !== 'outerShadow') ||
		(picture.line?.compound && picture.line.compound !== 'sng') ||
		(!picture.line?.compound && picture.style?.line?.idx) ||
		(!picture.hasExplicitEffects && picture.style?.effect?.idx)
	);
}

export function pictureStyleMarkup(
	picture: ImageObject,
	box: { w: number; h: number },
	scale: number,
	theme: ThemePalette | undefined,
): string | undefined {
	if (!pictureNeedsStyleSvg(picture)) return undefined;
	return currentXlsxShapePaintKit()?.pictureStyleSvg(
		picture,
		box,
		scale,
		theme,
		`xpic${++serial}-`,
	);
}

/** Keep the original paint node live for pixel effects and tile-size probes. */
export function pictureArt(
	doc: Document,
	picture: ImageObject,
	url: string,
	box: { w: number; h: number },
) {
	const svg = pictureSvg(
		doc,
		{
			kind: 'picture',
			...(picture.crop ? { crop: picture.crop } : {}),
			...(picture.effects ? { effects: picture.effects } : {}),
			...(picture.layout ? { layout: picture.layout } : {}),
		},
		url,
		box.w,
		box.h,
	);
	svg.setAttribute('aria-hidden', 'true');
	// Inside a group, percentages would refer to the whole group viewport.
	svg.style.width = `${box.w}px`;
	svg.style.height = `${box.h}px`;
	return svg;
}

/** A clipped picture surface and its inherited or authored outer frame. */
export function paintPictureFrame(
	node: HTMLElement,
	picture: ImageObject,
	box: { w: number; h: number },
	scale: number,
	theme: ThemePalette | undefined,
): HTMLElement | SVGElement {
	const doc = node.ownerDocument;
	const style = pictureStyleMarkup(picture, box, scale, theme);
	if (style) {
		const svg = svgNode(doc, `<svg style="overflow:visible" aria-hidden="true">${style}</svg>`);
		svg.setAttribute('width', String(Number.isFinite(box.w) ? box.w : 0));
		svg.setAttribute('height', String(Number.isFinite(box.h) ? box.h : 0));
		node.append(svg);
		return svg.querySelector<SVGElement>('[data-picture-art]')!;
	}
	const path = pictureFramePath(picture, box.w, box.h);
	const surface = h(doc, 'div');
	Object.assign(surface.style, { position: 'absolute', inset: '0', overflow: 'hidden' });
	if (path) surface.style.clipPath = `path("${path}")`;
	node.append(surface);
	const outer = shapeShadow(picture, theme);
	if (outer) {
		const scheme = drawingSchemeColors(theme);
		const shadow = resolveDrawingOuterShadow(outer, { scheme: (name) => scheme[name] });
		if (shadow) {
			const color = `color-mix(in srgb, ${shadow.color} ${shadow.opacity * 100}%, transparent)`;
			const offset = `${shadow.dx * scale}px ${shadow.dy * scale}px`;
			if (path)
				node.style.filter = `drop-shadow(${offset} ${(shadow.blur * scale) / 2}px ${color})`;
			else node.style.boxShadow = `${offset} ${shadow.blur * scale}px ${color}`;
		}
	}
	const { stroke, width, dash } = shapeStroke(picture, scale, theme);
	if (stroke === 'none') return surface;
	if (path) {
		const ns = 'http://www.w3.org/2000/svg';
		const border = doc.createElementNS(ns, 'svg');
		border.setAttribute('width', String(box.w));
		border.setAttribute('height', String(box.h));
		border.setAttribute('aria-hidden', 'true');
		Object.assign(border.style, {
			position: 'absolute',
			inset: '0',
			pointerEvents: 'none',
			overflow: 'visible',
		});
		const outline = doc.createElementNS(ns, 'path');
		outline.setAttribute('d', path);
		outline.setAttribute('fill', 'none');
		outline.setAttribute('stroke', stroke);
		outline.setAttribute('stroke-width', String(width));
		if (dash) outline.setAttribute('stroke-dasharray', dash);
		border.append(outline);
		node.append(border);
	} else {
		const border = h(doc, 'span', '', { 'aria-hidden': 'true' });
		Object.assign(border.style, {
			position: 'absolute',
			inset: '0',
			pointerEvents: 'none',
			boxShadow: `inset 0 0 0 ${width}px ${stroke}`,
		});
		node.append(border);
	}
	return surface;
}
