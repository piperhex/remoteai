/**
 * Convert one static page SVG (from `exportPageSvg`) into a vector PDF page: paths with fill,
 * stroke, dash, caps and joins, arrowhead markers, rect clips, real text and embedded images.
 * What the PDF cannot draw degrades and is listed (`degraded`); what it cannot represent at all
 * throws `PdfFallback` inside `convertSvgPage`, which then reports `fallback` so the caller can
 * use a picture of the page instead.
 */
import type { PdfFontSet } from './pdf-embedded-font';
import type { AffineMatrix } from '../../geometry/affine';
import { PdfVectorPage, type PdfImageResource } from './pdf-vector';
import { isRectanglePath, pathEnds, pathOperators, parsePath, type PathSegment } from './pdf-path';
import { paintPdfImage, paintPdfPath, type PdfPathPaintOptions } from './pdf-drawing';
import { drawSvgText, type SvgFontFamilyMapper } from './pdf-svg-text';
import { gradientPaint, isGradient, pathBounds, type GradientPaint } from './pdf-svg-gradient';
import { PDF_SVG_NOTES, type PdfSvgNoteCode } from './pdf-svg-notes';
import { childElements, descendantElements, elementId } from './pdf-svg-dom';
import { basicShapePath } from './pdf-svg-shapes';
import { paintSvgShadow, readShadowFilter } from './pdf-svg-shadow';
import { viewBoxMatrix } from './pdf-svg-viewbox';
import {
	hrefOf,
	number,
	parseColor,
	parseTransform,
	PdfFallback,
	resolveCurrentColor,
	urlId,
	type Rgba,
} from './pdf-svg-style';

export interface SvgPageConversion {
	/** The vector page, or `undefined` when `fallback` lists why it cannot be vector. */
	page?: PdfVectorPage;
	fallback: string[];
	degraded: string[];
}

const MAX_NODES = 250_000;
const SKIPPED = new Set([
	'defs',
	'title',
	'desc',
	'metadata',
	'clipPath',
	'marker',
	'symbol',
	'linearGradient',
	'radialGradient',
	'stop',
	'filter',
	'mask',
	'style',
]);

/** Every distinct image `href` (data URL) the page draws, for the caller to decode. */
export function collectSvgImages(svg: Element): string[] {
	const found = new Set<string>();
	for (const node of descendantElements(svg)) {
		if (node.localName !== 'use' && node.localName !== 'image') continue;
		const image = imageHref(svg, node);
		if (image) found.add(image);
	}
	return [...found];
}

function elementById(root: Element, id: string): Element | undefined {
	for (const node of descendantElements(root))
		if (node.hasAttribute('id') && elementId(node) === id) return node;
	return undefined;
}

function imageHref(root: Element, node: Element): string | undefined {
	const href = hrefOf(node);
	if (!href) return undefined;
	if (!href.startsWith('#')) return href;
	const target = elementById(root, href.slice(1));
	const image =
		target?.localName === 'image'
			? target
			: target && descendantElements(target).find((child) => child.localName === 'image');
	return image ? (hrefOf(image) ?? undefined) : undefined;
}

class Converter {
	readonly degraded = new Set<PdfSvgNoteCode>();
	#nodes = 0;
	constructor(
		readonly root: Element,
		readonly page: PdfVectorPage,
		readonly images: ReadonlyMap<string, PdfImageResource>,
		readonly fonts?: PdfFontSet,
		readonly familyOf?: SvgFontFamilyMapper,
		readonly allowPathClip = true,
		readonly allowPatterns = true,
		readonly pathPaint?: PdfPathPaintOptions,
	) {}
	/** Set while a glow group is drawn: the halo width in the group's units. */
	#glow: number | undefined;
	resetLayer(): void {
		this.#glow = undefined;
	}
	#ids = new Map<string, Element>();
	#byId(id: string | undefined): Element | undefined {
		if (!id) return undefined;
		if (!this.#ids.size)
			for (const node of descendantElements(this.root))
				if (node.hasAttribute('id')) this.#ids.set(elementId(node), node);
		return this.#ids.get(id);
	}
	/** Office preset geometry or a single image covering the entire repeating tile. */
	#pattern(value: string | null): { tile: PdfVectorPage; matrices: AffineMatrix[] } | undefined {
		if (!this.allowPatterns) return undefined;
		const pattern = this.#byId(urlId(value));
		if (pattern?.localName !== 'pattern' || !pattern.hasAttribute('data-office-pattern'))
			return undefined;
		const width = number(pattern.getAttribute('width'));
		const height = number(pattern.getAttribute('height'));
		if (!(width > 0 && height > 0)) return undefined;
		const matrices = parseTransform(pattern.getAttribute('patternTransform'));
		if (pattern.getAttribute('data-office-pattern') === 'image') {
			const [child, extra] = childElements(pattern);
			if (!child || extra || !['image', 'use'].includes(child.localName))
				throw new PdfFallback('unsupported Office pattern tile');
			const href = imageHref(this.root, child);
			const image = href && this.images.get(href);
			if (!image) throw new PdfFallback('pattern picture that could not be decoded');
			// Keep the small tile pitch in the matrix so it rounds only after scaling to points.
			const tile = new PdfVectorPage(1, 1);
			paintPdfImage(tile, { image, width: 1, height: 1, alpha: 1, x: 0, y: 0 });
			matrices.push([width, 0, 0, height, 0, 0]);
			return { tile, matrices };
		}
		const tile = new PdfVectorPage(width, height);
		const converter = new Converter(pattern, tile, new Map(), undefined, undefined, true, false);
		for (const child of childElements(pattern)) {
			if (!['defs', 'rect', 'circle', 'line', 'polygon', 'path'].includes(child.localName))
				throw new PdfFallback('unsupported Office pattern tile');
			converter.walk(child, 1);
		}
		return { tile, matrices };
	}
	/** A flat colour, or (for fills with `bounds`) a gradient shading. */
	#paint(
		value: string | null,
		bounds?: [number, number, number, number],
		gradient = false,
	): Rgba | GradientPaint | null {
		const id = urlId(value);
		if (!id) return parseColor(value);
		const target = this.#byId(id);
		if (isGradient(target)) {
			if (gradient) {
				const paint = gradientPaint(target, bounds);
				if (paint) {
					if (paint.variableOpacity && !paint.shading.opacityMask)
						this.degraded.add('gradientOpacityAveraged');
					if (paint.spreadApproximated) this.degraded.add('gradientSpreadApproximated');
					return paint;
				}
			}
			const stops = childElements(target).filter((child) => child.localName === 'stop');
			const stop = stops[Math.floor(stops.length / 2)];
			this.degraded.add(gradient ? 'gradientFlatFill' : 'gradientOutlineFlat');
			if (!stop) return null;
			const color = parseColor(stop.getAttribute('stop-color') ?? '#000000');
			return color && { ...color, a: color.a * number(stop.getAttribute('stop-opacity'), 1) };
		}
		if ((target as Element | undefined)?.localName === 'pattern')
			throw new PdfFallback('pattern fill');
		return null;
	}
	walk(element: Element, alpha: number): void {
		if (++this.#nodes > MAX_NODES) throw new PdfFallback('too many drawing nodes');
		const name = element.localName;
		if (SKIPPED.has(name) || element.getAttribute('display') === 'none') return;
		const shadow = element.hasAttribute('data-shadow');
		const glow = element.hasAttribute('data-glow');
		if (glow) {
			this.degraded.add('glowApproximated');
			this.#glow = this.#glowWidth(element);
		}
		if (element.hasAttribute('data-reflection') || element.hasAttribute('mask')) {
			this.degraded.add('reflectionDropped');
			return;
		}
		if (element.hasAttribute('data-bevel')) {
			this.degraded.add('bevelDropped');
			return;
		}
		if (element.hasAttribute('data-group3d-perspective'))
			this.degraded.add('groupPerspectiveAffine');
		if (element.hasAttribute('data-solid3d')) this.degraded.add('solid3dFlat');
		else if (element.hasAttribute('data-perspective')) this.degraded.add('perspectiveParallel');
		if (element.hasAttribute('data-embedded-chart')) throw new PdfFallback('embedded chart');
		const filter = element.hasAttribute('filter') && !glow;
		const soft = filter
			? readShadowFilter(this.#byId(urlId(element.getAttribute('filter'))))
			: undefined;
		const opacity = alpha * number(element.getAttribute('opacity'), 1) * (glow ? 0.5 : 1);
		const transforms = parseTransform(element.getAttribute('transform'));
		const clip = this.#clip(element);
		const wrap = transforms.length > 0 || !!clip;
		if (wrap) {
			this.page.save();
			for (const matrix of transforms) this.page.concat(matrix);
			clip?.();
		}
		// A blurred shadow group is drawn as its soft silhouette; a drop shadow goes beneath.
		const painted = soft
			? paintSvgShadow(this.page, element, soft, opacity, this.fonts, this.familyOf)
			: 'none';
		if (filter && painted === 'none')
			this.degraded.add(shadow ? 'shadowBlurDropped' : 'filterDropped');
		if (painted === 'replaced') {
			if (wrap) this.page.restore();
			return;
		}
		switch (name) {
			case 'g':
				for (const child of childElements(element)) this.walk(child, opacity);
				break;
			case 'svg':
				this.#nestedSvg(element, opacity);
				break;
			case 'path':
				this.#path(element, element.getAttribute('d') ?? '', opacity);
				break;
			case 'text':
				drawSvgText(this.page, element, opacity, this.fonts, this.familyOf);
				break;
			case 'rect':
			case 'circle':
			case 'ellipse':
			case 'line':
			case 'polyline':
			case 'polygon': {
				const d = basicShapePath(element);
				if (d) this.#path(element, d, opacity);
				break;
			}
			case 'use':
			case 'image':
				this.#image(element, opacity);
				break;
			default:
				throw new PdfFallback(`<${name}> element`);
		}
		if (wrap) this.page.restore();
		if (glow) this.#glow = undefined;
	}
	#nestedSvg(element: Element, opacity: number): void {
		const x = Number(element.getAttribute('x') ?? 0);
		const y = Number(element.getAttribute('y') ?? 0);
		const width = Number(element.getAttribute('width') ?? NaN);
		const height = Number(element.getAttribute('height') ?? NaN);
		const sized = [x, y, width, height].every(Number.isFinite);
		if (sized) {
			if (width <= 0 || height <= 0) return;
			const matrix = viewBoxMatrix(element, width, height);
			if (!matrix.every(Number.isFinite)) throw new PdfFallback('SVG viewport transform');
			this.page.save();
			if (x || y) this.page.concat([1, 0, 0, 1, x, y]);
			// Clip the viewport before mapping the cropped source coordinates into it.
			if (element.getAttribute('overflow') !== 'visible') {
				this.page.rect(0, 0, width, height);
				this.page.op('W n');
			}
			this.page.concat(matrix);
		}
		for (const child of childElements(element)) this.walk(child, opacity);
		if (sized) this.page.restore();
	}
	/** The dilation of a glow's filter, as a stroke width (the radius reaches `size / 2`). */
	#glowWidth(element: Element): number {
		const filter = this.#byId(urlId(element.getAttribute('filter')));
		const radius = number(
			(filter ? childElements(filter) : [])
				.find((child) => child.localName === 'feMorphology')
				?.getAttribute('radius') ?? null,
		);
		return Math.max(0, radius * 2);
	}
	#clip(element: Element): (() => void) | undefined {
		const id = urlId(element.getAttribute('clip-path'));
		if (!id) return undefined;
		const target = this.#byId(id);
		const shapes = target ? childElements(target) : [];
		const shape = shapes[0];
		if (
			target?.localName !== 'clipPath' ||
			target.getAttribute('clipPathUnits') === 'objectBoundingBox' ||
			target.hasAttribute('transform') ||
			shapes.length !== 1 ||
			!shape ||
			shape.hasAttribute('transform')
		)
			throw new PdfFallback('clip path');
		if (shape.localName === 'rect')
			return () => {
				this.page.rect(
					number(shape.getAttribute('x')),
					number(shape.getAttribute('y')),
					number(shape.getAttribute('width')),
					number(shape.getAttribute('height')),
				);
				this.page.op('W n');
			};
		const path = shape.localName === 'path' ? parsePath(shape.getAttribute('d') ?? '') : undefined;
		if (!path?.length || (!this.allowPathClip && !isRectanglePath(path)))
			throw new PdfFallback('clip path');
		return () => {
			for (const operator of pathOperators(path)) this.page.op(operator);
			this.page.op(shape.getAttribute('clip-rule') === 'evenodd' ? 'W* n' : 'W n');
		};
	}
	#path(element: Element, d: string, alpha: number): void {
		const segments = parsePath(d);
		if (!segments) throw new PdfFallback('path data');
		if (!segments.length) return;
		const bounds = pathBounds(segments);
		const fillValue = resolveCurrentColor(element, element.getAttribute('fill') ?? '#000000');
		const pattern = this.#pattern(fillValue);
		const painted = pattern ? null : this.#paint(fillValue, bounds, true);
		const gradient = painted && 'shading' in painted ? painted : undefined;
		const fill = gradient ? { r: 0, g: 0, b: 0, a: gradient.opacity } : (painted as Rgba | null);
		const flat = this.#paint(
			resolveCurrentColor(element, element.getAttribute('stroke')),
		) as Rgba | null;
		// A glow is a halo: the shape's own colour, stroked wide.
		const stroke = this.#glow !== undefined ? (fill ?? flat) : flat;
		const fillOpacity = number(element.getAttribute('fill-opacity'), 1);
		const strokeOpacity = number(element.getAttribute('stroke-opacity'), 1);
		const width =
			this.#glow !== undefined
				? this.#glow + number(element.getAttribute('stroke-width'), 0)
				: number(element.getAttribute('stroke-width'), 1);
		const outline = stroke && width > 0 && alpha * stroke.a * strokeOpacity > 0;
		const join = this.#glow !== undefined ? 'round' : element.getAttribute('stroke-linejoin');
		const cap = element.getAttribute('stroke-linecap');
		const dash = outline
			? (element.getAttribute('stroke-dasharray') ?? '')
					.split(/[\s,]+/)
					.map(Number)
					.filter((value) => Number.isFinite(value) && value >= 0)
			: [];
		const evenOdd = element.getAttribute('fill-rule') === 'evenodd';
		if (pattern && alpha * fillOpacity > 0) {
			this.page.save();
			if (alpha * fillOpacity < 1) this.page.alpha(alpha * fillOpacity);
			this.page.fillPattern(pattern.tile, pattern.matrices);
			for (const operator of pathOperators(segments)) this.page.op(operator);
			this.page.op(evenOdd ? 'f*' : 'f');
			this.page.restore();
		}
		this.page.save();
		paintPdfPath(
			this.page,
			segments,
			{
				alpha,
				evenOdd,
				...(gradient
					? { shading: { ...gradient, opacity: gradient.opacity * fillOpacity } }
					: fill && { fill: { ...fill, a: fill.a * fillOpacity } }),
				...(outline && {
					stroke: {
						color: { ...stroke, a: stroke.a * strokeOpacity },
						width,
						cap: cap === 'round' ? 1 : cap === 'square' ? 2 : 0,
						join: join === 'round' ? 1 : join === 'bevel' ? 2 : 0,
						dash: dash.some((value) => value > 0) ? dash : [],
					},
				}),
			},
			this.pathPaint,
		);
		this.page.restore();
		if (outline) this.#markers(element, segments, alpha);
	}
	#markers(element: Element, segments: readonly PathSegment[], alpha: number): void {
		const ends = pathEnds(segments);
		for (const side of ['start', 'end'] as const) {
			const marker = this.#byId(urlId(element.getAttribute(`marker-${side}`)));
			const at = ends[side];
			if (!marker || marker.localName !== 'marker' || !at) continue;
			const [minX, minY, vw, vh] = (marker.getAttribute('viewBox') ?? '0 0 3 3')
				.split(/[\s,]+/)
				.map(Number) as [number, number, number, number];
			void minX;
			void minY;
			const mw = number(marker.getAttribute('markerWidth'), 3),
				mh = number(marker.getAttribute('markerHeight'), 3);
			const scale = Math.min(mw / vw, mh / vh);
			if (!Number.isFinite(scale) || scale <= 0) continue;
			const angle = side === 'start' ? at.angle + Math.PI : at.angle;
			const cos = Math.cos(angle),
				sin = Math.sin(angle);
			this.page.save();
			this.page.concat([cos, sin, -sin, cos, at.x, at.y]);
			this.page.concat([scale, 0, 0, scale, 0, 0]);
			this.page.concat([
				1,
				0,
				0,
				1,
				-number(marker.getAttribute('refX')),
				-number(marker.getAttribute('refY')),
			]);
			for (const child of childElements(marker)) this.walk(child, alpha);
			this.page.restore();
		}
	}
	#image(element: Element, alpha: number): void {
		const href = imageHref(this.root, element);
		const resource = href ? this.images.get(href) : undefined;
		if (!resource) throw new PdfFallback('picture that could not be decoded');
		const w = number(element.getAttribute('width'), 0),
			h = number(element.getAttribute('height'), 0);
		if (!(w > 0 && h > 0)) return;
		const x = number(element.getAttribute('x')),
			y = number(element.getAttribute('y'));
		this.page.save();
		paintPdfImage(this.page, { width: w, height: h, x, y, alpha, image: resource });
		this.page.restore();
	}
}

/**
 * Convert the static page SVG to a PDF page `widthIn` x `heightIn` inches. Never throws for
 * unsupported content: it returns `fallback` reasons instead.
 */
export function convertSvgPage(
	svg: Element,
	widthIn: number,
	heightIn: number,
	images: ReadonlyMap<string, PdfImageResource>,
	fonts?: PdfFontSet,
	familyOf?: SvgFontFamilyMapper,
): SvgPageConversion {
	const page = new PdfVectorPage(widthIn * 72, heightIn * 72);
	const converter = new Converter(svg, page, images, fonts, familyOf);
	try {
		// SVG user space is y-down inches: map it to PDF points, origin bottom left.
		page.concat([72, 0, 0, -72, 0, page.height]);
		for (const child of childElements(svg)) converter.walk(child, 1);
		return {
			page,
			fallback: [],
			degraded: [...converter.degraded].map((code) => PDF_SVG_NOTES[code]),
		};
	} catch (error) {
		if (error instanceof PdfFallback)
			return { fallback: [`Unsupported content: ${error.message}.`], degraded: [] };
		throw error;
	}
}

/**
 * Draw the children of one `<svg>` root into `page` in the page's current space (SVG user
 * units). Throws `PdfFallback` for content the vector path cannot represent, so a caller can
 * draw that subtree as a picture instead; returns what was simplified, as codes
 * (`PDF_SVG_NOTES` has their English).
 */
export function drawSvgSubtree(
	page: PdfVectorPage,
	svg: Element,
	images: ReadonlyMap<string, PdfImageResource>,
	fonts?: PdfFontSet,
	alpha = 1,
	allowPathClip = true,
	pathPaint?: PdfPathPaintOptions,
): PdfSvgNoteCode[] {
	const converter = new Converter(
		svg,
		page,
		images,
		fonts,
		undefined,
		allowPathClip,
		true,
		pathPaint,
	);
	for (const child of childElements(svg)) converter.walk(child, alpha);
	return [...converter.degraded];
}

/** Paints top-level SVG layers independently and keeps the layers the writer supports. */
export function drawSvgLayers(
	page: PdfVectorPage,
	svg: Element,
	images: ReadonlyMap<string, PdfImageResource>,
	fonts?: PdfFontSet,
	alpha = 1,
	familyOf?: SvgFontFamilyMapper,
): { omitted: string[]; notes: string[] } {
	const converter = new Converter(svg, page, images, fonts, familyOf);
	const omitted: string[] = [];
	for (const child of childElements(svg)) {
		try {
			page.paint(() => converter.walk(child, alpha));
		} catch (error) {
			if (!(error instanceof PdfFallback)) throw error;
			converter.resetLayer();
			omitted.push(error.message);
		}
	}
	return { omitted, notes: [...converter.degraded].map((code) => PDF_SVG_NOTES[code]) };
}
