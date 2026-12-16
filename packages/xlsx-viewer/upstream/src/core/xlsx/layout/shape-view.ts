// Draws a worksheet shape, connector or group as SVG from the shared preset geometry tables
// (`geometry/preset-shape-evaluator`), the shared custom-geometry path data and the DrawingML
// fill, outline and text body. The Excel UI only paints this string (docs/xlsx/dev/parity-status.md).
import { drawingPathData } from '../../drawingml/path-data';
import { resolveDrawingOuterShadow, svgDropShadowElement } from '../../drawingml/drawing-shadow';
import { renderWordArtSvg } from '../../drawingml/word-art-svg';
import {
	CALC_DRAWING_UNIT,
	calcDrawingCoordinate,
	calcDrawingFontSize,
} from '../../drawingml/print-font-size';
import type {
	DrawingTextBody,
	DrawingTextParagraph,
	DrawingTextSpacing,
} from '../../drawingml/types';
import { loadedXlsxGeometryKit } from '../geometry-engine';
import { loadedXlsxShapePaintKit } from './shape-paint-engine';
import { rotateDelta } from '../../geometry/element-transform';
import type { ThemePalette } from '../model';
import type { ShapeNode } from '../model-shapes';
import { drawingSchemeColors } from '../drawing-theme';
import { resolveThemeTypeface, workbookFontFamily } from './font-stack';
import {
	EMU_PER_PX,
	shapeColor,
	shapeEffects,
	shapeFill,
	shapeShadow,
	shapeStroke,
	type ShapePictureSource,
} from './shape-paint';
import { escapeSvg } from './svg-escape';

interface Box {
	x: number;
	y: number;
	w: number;
	h: number;
}

interface Context {
	theme: ThemePalette | undefined;
	/** Pixels per pixel at 100%: the sheet zoom / 100. */
	scale: number;
	prefix: string;
	counter: { n: number };
	defs: string[];
	equations:
		| { paragraphs: NonNullable<ShapeNode['equationParagraphs']>; scale: number }[]
		| undefined;
	textAscent?: ((family: string, bold: boolean, italic: boolean) => number | undefined) | undefined;
	useParagraphSpacing?: boolean;
	calcPrint?: boolean;
	textDevice?: { pixelHeight: number; widthScale: number };
	/** Draws a picture or chart member of a group into its box (the host owns images and charts). */
	member?: (node: ShapeNode, box: Box) => string | undefined;
	actionSlots?: ReadonlyMap<ShapeNode, number>;
	/** Resolves the picture of a picture fill (the host owns the package parts). */
	picture?: ShapePictureSource | undefined;
}

const round = (value: number) => Math.round(value * 100) / 100;
const POINT_PX = 96 / 72;
const DEFAULT_FONT_PT = 11;

/** Greedy wrap with an average glyph width estimate (the core has no text measurer). */
export function wrapShapeLine(
	text: string,
	widthPx: number,
	fontPx: number,
	spacingPx = 0,
): string[] {
	const perLine = Math.max(1, Math.floor(widthPx / Math.max(1, fontPx * 0.52 + spacingPx)));
	if (text.length <= perLine) return [text];
	const lines: string[] = [];
	let current = '';
	for (const word of text.split(/\s+/)) {
		if (current && current.length + 1 + word.length > perLine) {
			lines.push(current);
			current = word;
		} else current = current ? `${current} ${word}` : word;
	}
	lines.push(current);
	return lines;
}

function paragraphText(body: DrawingTextBody, paragraph: DrawingTextParagraph) {
	const first = paragraph.runs[0];
	return {
		text: paragraph.runs.map((run) => run.text).join(''),
		sizePt: first?.sizePt ?? paragraph.defaultProperties?.sizePt ?? DEFAULT_FONT_PT,
		spacingPt: first?.spacingPt ?? paragraph.defaultProperties?.spacingPt ?? 0,
		kernPt: first?.kernPt ?? paragraph.defaultProperties?.kernPt,
		bold: first?.bold ?? paragraph.defaultProperties?.bold ?? false,
		italic: first?.italic ?? paragraph.defaultProperties?.italic ?? false,
		typeface: first?.typeface ?? paragraph.defaultProperties?.typeface,
		color: first?.color ?? paragraph.defaultProperties?.color,
		align: paragraph.align ?? 'l',
		body,
	};
}

function calcRotatedTextOrigin(box: Box, rotation: number): { x: number; y: number } {
	const unit = CALC_DRAWING_UNIT;
	const width = Math.round(box.w / unit);
	const height = Math.round(box.h / unit);
	const corners = [
		{ x: 0, y: 0 },
		rotateDelta(width, 0, -rotation),
		rotateDelta(0, height, -rotation),
		rotateDelta(width, height, -rotation),
	];
	const integer = (value: number) => Math.sign(value) * Math.round(Math.abs(value));
	const snapCenter = (axis: 'x' | 'y') => {
		const coords = corners.map((point) => integer(point[axis]));
		return Math.floor((Math.min(...coords) + Math.max(...coords)) / 2);
	};
	const center = rotateDelta(width / 2, height / 2, -rotation);
	// Calc first centers the inclusive text rectangle on the integer bounds of the rotated shape.
	return {
		x: (snapCenter('x') - center.x + width / 2 - Math.ceil(width / 2)) * unit,
		y: (snapCenter('y') - center.y + height / 2 - Math.ceil(height / 2)) * unit,
	};
}

function textSvg(
	node: ShapeNode,
	rect: Box,
	ctx: Context,
	rotationOrigin?: { x: number; y: number },
): string {
	const fallback = ctx.equations ? undefined : node.equationFallbackText;
	const body = fallback?.body ?? node.text;
	if (!body) return '';
	if (node.wordArt) {
		return renderWordArtSvg({
			id: `${ctx.prefix}word-art-${ctx.counter.n++}`,
			style: node.wordArt,
			lines: body.paragraphs.map((paragraph) => paragraph.runs.map((run) => run.text).join('')),
			width: rect.w,
			height: rect.h,
			x: rect.x,
			y: rect.y,
			fontPx: (body.paragraphs[0]?.runs[0]?.sizePt ?? 30) * POINT_PX * ctx.scale,
			scale: ctx.scale,
		});
	}
	// Calc's drawing defaults are 2.5 mm on either side and 1.25 mm vertically.
	const defaultHorizontal = ctx.calcPrint ? 90_000 : 91_440;
	const defaultVertical = ctx.calcPrint ? 45_000 : 45_720;
	const inset = (value: number) => (value / EMU_PER_PX) * ctx.scale;
	const left = inset(body.insetsEmu?.left ?? defaultHorizontal);
	const right = inset(body.insetsEmu?.right ?? defaultHorizontal);
	const top = inset(body.insetsEmu?.top ?? defaultVertical);
	const bottom = inset(body.insetsEmu?.bottom ?? defaultVertical);
	const innerW = Math.max(1, rect.w - left - right);
	if (node.equationParagraphs && ctx.equations) {
		const index = ctx.equations.push({ paragraphs: node.equationParagraphs, scale: ctx.scale }) - 1;
		return `<foreignObject data-equation-text="${index}" x="${round(rect.x + left)}" y="${round(rect.y + top)}" width="${round(innerW)}" height="${round(Math.max(1, rect.h - top - bottom))}"/>`;
	}
	const lines: {
		text: string;
		fontPx: number;
		height: number;
		before: number;
		after: number;
		spacingPx: number;
		kerning: 'normal' | 'none' | undefined;
		color: string;
		bold: boolean;
		italic: boolean;
		align: string;
		family: string;
	}[] = [];
	const paragraphs =
		node.equationParagraphs && !fallback
			? node.equationParagraphs.map((segments, index) => ({
					...body.paragraphs[index],
					runs: [
						{
							text: segments.map((run) => (run.kind === 'text' ? run.text : run.fallback)).join(''),
						},
					],
				}))
			: body.paragraphs;
	for (const paragraph of paragraphs) {
		const info = paragraphText(body, paragraph);
		const fontPx = info.sizePt * POINT_PX * ctx.scale;
		const spacingPx = info.spacingPt * POINT_PX * ctx.scale;
		const color =
			shapeColor(info.color, ctx.theme, ctx.calcPrint) ??
			shapeColor(node.style?.font?.color, ctx.theme, ctx.calcPrint) ??
			'#000000';
		// A shape without a typeface draws in the theme's minor font (Excel's `fontRef` default).
		const family = workbookFontFamily(
			resolveThemeTypeface(info.typeface, ctx.theme) ??
				(node.style?.font?.idx === 'major' ? ctx.theme?.majorFont : ctx.theme?.minorFont),
		);
		const authoredLines = info.text.split(/\r\n|\r|\n/u);
		const wrapped = (fallback ? fallback.noWrap : node.wrapText === false)
			? authoredLines
			: authoredLines.flatMap((line) => wrapShapeLine(line, innerW, fontPx, spacingPx));
		const spacing = (value: DrawingTextSpacing | undefined, fallback: number) =>
			ctx.useParagraphSpacing && value
				? value.value * (value.unit === 'points' ? POINT_PX * ctx.scale : fontPx)
				: fallback;
		for (const [index, text] of wrapped.entries())
			lines.push({
				text,
				fontPx,
				height: spacing(paragraph.lineSpacing, fontPx * 1.2),
				before: index === 0 ? spacing(paragraph.spaceBefore, 0) : 0,
				after: index === wrapped.length - 1 ? spacing(paragraph.spaceAfter, 0) : 0,
				spacingPx,
				kerning:
					info.kernPt === undefined
						? ctx.calcPrint
							? 'normal'
							: undefined
						: info.sizePt >= info.kernPt
							? 'normal'
							: 'none',
				color,
				bold: info.bold,
				italic: info.italic,
				align: info.align,
				family,
			});
	}
	if (!lines.length) return '';
	const total = lines.reduce((sum, line) => sum + line.height + line.before + line.after, 0);
	const anchor = body.anchor ?? 't';
	let y =
		rect.y +
		(anchor === 'ctr' ? (rect.h - total) / 2 : anchor === 'b' ? rect.h - total - bottom : top);
	// Calc expands the unwrapped fallback text box to fit its authored equation line.
	const expandedFallback = ctx.calcPrint && fallback?.autoFit && fallback.noWrap;
	const calcRotation = ctx.calcPrint ? node.rotation : undefined;
	const clip = expandedFallback ? undefined : `${ctx.prefix}c${ctx.counter.n++}`;
	if (clip)
		ctx.defs.push(
			`<clipPath id="${escapeSvg(clip)}"><rect x="${round(rect.x)}" y="${round(rect.y)}" width="${round(rect.w)}" height="${round(rect.h)}"/></clipPath>`,
		);
	const spans = lines.map((line) => {
		const x =
			line.align === 'ctr'
				? rect.x + left + innerW / 2
				: line.align === 'r'
					? rect.x + left + innerW
					: rect.x + left;
		const anchorAttr = line.align === 'ctr' ? 'middle' : line.align === 'r' ? 'end' : 'start';
		const ascent = ctx.textAscent?.(line.family, line.bold, line.italic);
		const baseline = y + line.before + line.fontPx * (ascent ?? 0.96);
		const printer = ctx.textDevice;
		const pixelHeight = printer?.pixelHeight;
		const size = pixelHeight
			? Math.max(1, Math.round(line.fontPx / pixelHeight)) * pixelHeight
			: ctx.calcPrint
				? calcDrawingFontSize(line.fontPx)
				: round(line.fontPx);
		const devicePixel = 96 / 720;
		const grid =
			expandedFallback || calcRotation
				? ` data-pdf-device-font-size="${(Math.round(size / devicePixel) * devicePixel) / CALC_DRAWING_UNIT}"`
				: '';
		const coord =
			calcRotation && !rotationOrigin
				? (value: number) => value - CALC_DRAWING_UNIT / 2
				: expandedFallback || rotationOrigin
					? calcDrawingCoordinate
					: round;
		const textX = coord(x) + (rotationOrigin?.x ?? 0);
		const textY = coord(baseline) + (rotationOrigin?.y ?? 0);
		const rotationGrid = calcRotation
			? ` data-pdf-rotation-grid="${CALC_DRAWING_UNIT}" data-pdf-rotation-angle="${calcRotation}"`
			: '';
		const stretch = printer
			? ` transform="translate(${x} 0) scale(${printer.widthScale} 1) translate(${-x} 0)"`
			: '';
		y += line.before + line.height + line.after;
		return `<text x="${textX}" y="${textY}" font-family="${escapeSvg(line.family)}" font-size="${size}" fill="${escapeSvg(line.color)}" text-anchor="${anchorAttr}"${grid}${rotationGrid}${stretch}${line.spacingPx ? ` letter-spacing="${round(line.spacingPx)}"` : ''}${line.kerning ? ` font-kerning="${line.kerning}"` : ''}${line.bold ? ' font-weight="bold"' : ''}${line.italic ? ' font-style="italic"' : ''}>${escapeSvg(line.text)}</text>`;
	});
	return clip ? `<g clip-path="url(#${escapeSvg(clip)})">${spans.join('')}</g>` : spans.join('');
}

function markerDef(
	ctx: Context,
	end: { type?: string } | undefined,
	color: string,
): string | undefined {
	if (!end?.type || end.type === 'none') return undefined;
	const id = `${ctx.prefix}m${ctx.counter.n++}`;
	const shape =
		end.type === 'oval'
			? '<circle cx="5" cy="5" r="4"/>'
			: end.type === 'diamond'
				? '<path d="M1 5 L5 1 L9 5 L5 9 Z"/>'
				: end.type === 'arrow'
					? '<path d="M1 1 L9 5 L1 9" fill="none" stroke-width="1.5"/>'
					: '<path d="M1 1 L9 5 L1 9 Z"/>';
	ctx.defs.push(
		`<marker id="${escapeSvg(id)}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse" fill="${escapeSvg(color)}" stroke="${escapeSvg(color)}">${shape}</marker>`,
	);
	return id;
}

function transformOf(node: ShapeNode, box: Box): string {
	return [
		node.rotation
			? `rotate(${node.rotation} ${round(box.x + box.w / 2)} ${round(box.y + box.h / 2)})`
			: '',
		node.flipH || node.flipV
			? `translate(${node.flipH ? round(2 * box.x + box.w) : 0} ${node.flipV ? round(2 * box.y + box.h) : 0}) scale(${node.flipH ? -1 : 1} ${node.flipV ? -1 : 1})`
			: '',
	]
		.filter(Boolean)
		.join(' ');
}

function actionSlot(node: ShapeNode, box: Box, ctx: Context): string {
	const slot = ctx.actionSlots?.get(node);
	if (slot === undefined || !Number.isSafeInteger(slot)) return '';
	// A horizontal or vertical connector has a zero-sized dimension.
	const w = node.kind === 'connector' ? Math.max(6, box.w) : box.w;
	const h = node.kind === 'connector' ? Math.max(6, box.h) : box.h;
	return `<foreignObject data-drawing-action="${slot}" x="${round(box.x + (box.w - w) / 2)}" y="${round(box.y + (box.h - h) / 2)}" width="${round(w)}" height="${round(h)}"></foreignObject>`;
}

function drawNode(node: ShapeNode, box: Box, ctx: Context): string {
	if (node.hidden) return '';
	const transform = transformOf(node, box);
	const open = transform ? `<g transform="${escapeSvg(transform)}">` : '<g>';
	const action = actionSlot(node, box, ctx);
	if (node.kind === 'picture' || node.kind === 'graphicFrame')
		return `${open}${ctx.member?.(node, box) ?? ''}${action}</g>`;
	if (node.kind === 'group') {
		const child = node.childFrame;
		const sx = child && child.width > 0 ? box.w / (child.width / 1) : 0;
		const sy = child && child.height > 0 ? box.h / child.height : 0;
		const inner = (node.children ?? [])
			.map((c) => {
				if (!child) return '';
				const cb: Box = {
					x: box.x + (c.frame.x - child.x) * sx,
					y: box.y + (c.frame.y - child.y) * sy,
					w: c.frame.width * sx,
					h: c.frame.height * sy,
				};
				return drawNode(c, cb, ctx);
			})
			.join('');
		return `${open}${inner}</g>`;
	}
	const id = `${ctx.prefix}g${ctx.counter.n++}`;
	const stroke = shapeStroke(node, ctx.scale, ctx.theme, ctx.calcPrint);
	const strokeWidth = ctx.calcPrint ? stroke.width.toFixed(6) : round(stroke.width);
	let paths: { d: string; fill?: string | undefined; stroke?: boolean | undefined }[] = [];
	let fillNone = false;
	let textRect: { l: number; t: number; r: number; b: number } | undefined;
	if (node.paths) {
		paths = node.paths.map((path) => ({
			d: drawingPathData(path, box.w, box.h),
			fill: path.fill,
			stroke: path.stroke,
		}));
	} else {
		// A shape met before the geometry has loaded is drawn as its box until it repaints.
		const geometry = loadedXlsxGeometryKit();
		const evaluated = geometry?.lookupPresetShape(node.geometry)
			? geometry.evaluatePresetShape(node.geometry, box.w, box.h, node.adjustments)
			: undefined;
		if (evaluated) {
			paths = evaluated.paths;
			fillNone = evaluated.fillNone;
			textRect = evaluated.textRect;
		}
	}
	if (!paths.length) paths = [{ d: `M0 0 H${round(box.w)} V${round(box.h)} H0 Z` }];
	const filled =
		fillNone || node.kind === 'connector' ? [] : paths.filter((path) => path.fill !== 'none');
	const paint = shapeFill(node, id, {
		theme: ctx.theme,
		calcPrint: ctx.calcPrint,
		width: box.w,
		height: box.h,
		scale: ctx.scale,
		outline: filled.length === 1 ? filled[0]?.d : undefined,
		picture: ctx.picture,
	});
	if (paint.defs) ctx.defs.push(paint.defs);
	// Path gradients and pictures are drawn under the outline, clipped to the filled paths.
	let underlay = '';
	if (paint.inline && filled.length) {
		const clip = `${id}clip`;
		// One untransformed path, in the box's own coordinates, so the PDF writer can clip to it.
		ctx.defs.push(
			`<clipPath id="${escapeSvg(clip)}"><path d="${escapeSvg(filled.map((path) => path.d).join(' '))}"/></clipPath>`,
		);
		underlay = `<g transform="translate(${round(box.x)} ${round(box.y)})"><g clip-path="url(#${escapeSvg(clip)})">${paint.inline}</g></g>`;
	}
	const head =
		node.kind === 'connector' ? markerDef(ctx, node.line?.headEnd, stroke.stroke) : undefined;
	const tail =
		node.kind === 'connector' ? markerDef(ctx, node.line?.tailEnd, stroke.stroke) : undefined;
	const body =
		underlay +
		paths
			.map((path) => {
				const fill =
					fillNone || path.fill === 'none' || node.kind === 'connector' ? 'none' : paint.fill;
				const line = path.stroke === false ? 'none' : stroke.stroke;
				return `<path d="${escapeSvg(path.d)}" transform="translate(${round(box.x)} ${round(box.y)})" fill="${escapeSvg(fill)}" stroke="${escapeSvg(line)}" stroke-width="${strokeWidth}" stroke-linejoin="miter"${stroke.dash ? ` stroke-dasharray="${escapeSvg(stroke.dash)}"` : ''}${head ? ` marker-start="url(#${escapeSvg(head)})"` : ''}${tail ? ` marker-end="url(#${escapeSvg(tail)})"` : ''}/>`;
			})
			.join('');
	const labelFrame = node.textFrame;
	const rect: Box =
		labelFrame && node.frame.width > 0 && node.frame.height > 0
			? {
					x: box.x + ((labelFrame.x - node.frame.x) * box.w) / node.frame.width,
					y: box.y + ((labelFrame.y - node.frame.y) * box.h) / node.frame.height,
					w: (labelFrame.width * box.w) / node.frame.width,
					h: (labelFrame.height * box.h) / node.frame.height,
				}
			: textRect
				? {
						x: box.x + textRect.l,
						y: box.y + textRect.t,
						w: textRect.r - textRect.l,
						h: textRect.b - textRect.t,
					}
				: box;
	const outer = shapeShadow(node, ctx.theme);
	const scheme = outer && drawingSchemeColors(ctx.theme);
	const shadow = outer && resolveDrawingOuterShadow(outer, { scheme: (name) => scheme?.[name] });
	const filter = shadow ? `${id}shadow` : undefined;
	if (filter && shadow)
		ctx.defs.push(
			`<filter id="${escapeSvg(filter)}" x="-100%" y="-100%" width="300%" height="300%">${svgDropShadowElement(
				{
					...shadow,
					dx: shadow.dx * ctx.scale,
					dy: shadow.dy * ctx.scale,
					blur: shadow.blur * ctx.scale,
				},
				{ number: (n) => String(round(n)), color: escapeSvg },
			)}</filter>`,
		);
	const rotationOrigin =
		ctx.calcPrint && node.rotation && node.kind === 'shape' && !node.flipH && !node.flipV
			? calcRotatedTextOrigin(box, node.rotation)
			: undefined;
	const drawn = body + textSvg(node, rect, ctx, rotationOrigin);
	const kit = loadedXlsxShapePaintKit();
	const content = kit
		? kit.paintShapeEffects(
				drawn,
				box,
				shapeEffects(node, ctx.theme),
				id,
				ctx.scale,
				ctx.theme,
				ctx.defs,
			)
		: drawn;
	return `${open}${filter ? `<g filter="url(#${escapeSvg(filter)})">${content}</g>` : content}${action}</g>`;
}

/**
 * A standalone `<svg>` for a top-level shape drawn into a `widthPx` by `heightPx` box (the
 * anchor's pixel box). `scale` is the sheet zoom / 100; `idPrefix` keeps the definitions of
 * several shapes on one page apart.
 */
export function shapeSvg(
	node: ShapeNode,
	widthPx: number,
	heightPx: number,
	options: {
		theme?: ThemePalette | undefined;
		scale?: number;
		idPrefix?: string;
		equations?: Context['equations'];
		/** Size of the source artwork before it is fitted to the anchor. */
		contentBox?: Box;
		/** Ascent in ems for the font used by the print device. */
		textAscent?: Context['textAscent'];
		/** Include authored line heights and paragraph spacing in the text layout. */
		useParagraphSpacing?: boolean;
		calcPrint?: boolean;
		/** Text scaling from the artwork's recording bounds to the print device. */
		textDevice?: Context['textDevice'];
		/** Draws the pictures and charts inside a group. */
		member?: Context['member'];
		/** Inert slots for a host's controls, inside the member's own transform. */
		actionSlots?: Context['actionSlots'];
		/** Resolves the pictures of picture fills to URLs. */
		picture?: ShapePictureSource;
	} = {},
): string {
	const w = Math.max(1, widthPx);
	const h = Math.max(1, heightPx);
	const ctx: Context = {
		theme: options.theme,
		scale: options.scale ?? 1,
		// Ids are XML names inside `url(#...)` references: keep the prefix to name characters.
		prefix: (options.idPrefix ?? 'xs').replace(/[^A-Za-z0-9_-]/g, '_'),
		counter: { n: 0 },
		defs: [],
		equations: options.equations,
		textAscent: options.textAscent,
		...(options.useParagraphSpacing && { useParagraphSpacing: true }),
		...(options.calcPrint && { calcPrint: true }),
		...(options.textDevice && { textDevice: options.textDevice }),
		...(options.member && { member: options.member }),
		...(options.actionSlots && { actionSlots: options.actionSlots }),
		...(options.picture && { picture: options.picture }),
	};
	const source = options.contentBox ?? { x: 0, y: 0, w, h };
	const artwork = drawNode(
		{ ...node, rotation: node.rotation ?? 0 },
		{ x: 0, y: 0, w: source.w, h: source.h },
		ctx,
	);
	const body = options.contentBox
		? `<g transform="scale(${w / source.w} ${h / source.h}) translate(${-source.x} ${-source.y})">${artwork}</g>`
		: artwork;
	const defs = ctx.defs.length ? `<defs>${ctx.defs.join('')}</defs>` : '';
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${round(w)}" height="${round(h)}" viewBox="0 0 ${round(w)} ${round(h)}" style="overflow:visible" role="img" aria-label="${escapeSvg(node.description || node.name || 'Shape')}">${defs}${body}</svg>`;
}
