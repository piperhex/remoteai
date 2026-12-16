import type { PdfTextFont } from './pdf-drawing-font';
import { pathOperators, type PathSegment } from './pdf-path';
import type { ImageItem, PathItem } from './pdf-scene-model';
import type { Rgba } from './pdf-svg-style';
import type { PdfTextSpacing, PdfVectorPage } from './pdf-vector';

export interface PdfPathPaintOptions {
	mapOpacity?: (opacity: number) => number;
	mapColorChannel?: (channel: number) => number;
}

/** A rectangle expressed in the current PDF coordinates. */
export type PdfPathRect = { rect: [x: number, y: number, width: number, height: number] };

/** Paints an already parsed path in its local space. */
export function paintPdfPath(
	page: PdfVectorPage,
	geometry: readonly PathSegment[] | PdfPathRect,
	path: Pick<PathItem, 'alpha' | 'evenOdd' | 'fill' | 'shading' | 'stroke'>,
	options?: PdfPathPaintOptions,
): void {
	const writePath = () => {
		if ('rect' in geometry) page.rect(...geometry.rect);
		else for (const operator of pathOperators(geometry)) page.op(operator);
	};
	const evenOdd = path.evenOdd ? '*' : '';
	const opacity = (value: number) =>
		options?.mapOpacity?.(path.alpha * value) ?? path.alpha * value;
	const channel = (value: number) => options?.mapColorChannel?.(value) ?? value;
	const shadingAlpha = path.shading ? opacity(path.shading.opacity) : 0;
	if (path.shading && shadingAlpha > 0) {
		page.save();
		if (shadingAlpha < 1) page.alpha(shadingAlpha, 1);
		writePath();
		page.op(`W${evenOdd} n`);
		page.paintShading(path.shading.shading, path.shading.matrices);
		page.restore();
	}
	const fillAlpha = path.fill ? opacity(path.fill.a) : 0;
	const strokeAlpha = path.stroke ? opacity(path.stroke.color.a) : 0;
	const fill = fillAlpha > 0 ? path.fill : undefined;
	const stroke = path.stroke && path.stroke.width > 0 && strokeAlpha > 0 ? path.stroke : undefined;
	if (!fill && !stroke) return;
	if ((fill && fillAlpha < 1) || (stroke && strokeAlpha < 1))
		page.alpha(fill ? fillAlpha : 1, stroke ? strokeAlpha : 1);
	if (fill) page.fillColor(channel(fill.r), channel(fill.g), channel(fill.b));
	if (stroke) {
		const { color, width, cap, join, dash } = stroke;
		page.strokeColor(channel(color.r), channel(color.g), channel(color.b));
		page.lineStyle(width, cap, join, dash);
	}
	writePath();
	page.op(fill && stroke ? `B${evenOdd}` : fill ? `f${evenOdd}` : 'S');
}

export function paintPdfImage(
	page: PdfVectorPage,
	{
		width,
		height,
		alpha,
		x,
		y,
		image,
	}: Pick<ImageItem, 'width' | 'height' | 'alpha' | 'x' | 'y' | 'image'>,
): void {
	if (!(width > 0 && height > 0)) return;
	if (alpha < 1) page.alpha(alpha);
	page.concat([width, 0, 0, -height, x, y + height]);
	page.drawImage(image);
}

interface PdfPaintedText {
	font: PdfTextFont;
	text: string;
	size: number;
	x: number;
	baseline: number;
	width: number;
	color: Rgba;
	alpha: number;
	spacing: PdfTextSpacing;
	underline: boolean;
	strike: boolean;
	decorationThickness: number;
}

/** Writes a positioned, resolved font run and its decorations. */
export function paintPdfText(page: PdfVectorPage, run: PdfPaintedText): void {
	const { font, size, x, baseline, color, spacing } = run;
	page.fillColor(color.r, color.g, color.b);
	if (run.alpha < 1) page.alpha(run.alpha);
	if (font.kind === 'embedded') page.embeddedText(font.font, size, x, baseline, run.text, spacing);
	else page.text(font.baseFont, size, x, baseline, font.encoded, spacing);
	if (spacing.invisible) return;
	if (run.underline) {
		page.rect(x, baseline + size * 0.12, run.width, run.decorationThickness);
		page.op('f');
	}
	if (run.strike) {
		page.rect(x, baseline - size * 0.3, run.width, run.decorationThickness);
		page.op('f');
	}
}
