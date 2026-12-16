import { calcDrawingCoordinate } from '../../drawingml/print-font-size';
import { rotateDelta } from '../../geometry/element-transform';
import { EMU_PER_PIXEL, EMU_PER_POINT, TWIPS_PER_POINT } from '../../units/constants';
import { calcChartPlaceholder } from '../../chart/render/chart-svg-calc-print';
import { primaryFamily } from '../../pdf/write/pdf-drawing-font';
import {
	collectSvgImages,
	drawSvgLayers,
	parseSvgMarkup,
	pdfCssFontMetrics,
	pdfCssTextWidth,
	pdfDataPictureResource,
	staticPdfText,
	type PdfFontSet,
	type PdfImageResource,
	type PdfOptimizeOptions,
	type PdfVectorPage,
} from '../../pdf/write';
import {
	anchorToPixelBox,
	chartView,
	controlListItems,
	controlPreviewDataUrl,
	controlPreviewSvg,
	controlStateIn,
	createGridMetrics,
	createRefEvaluator,
	formControlSvg,
	renderChartSvg,
	shapeSvg,
	workbookFontFamily,
	type CalcEngine,
	type DrawingAnchor,
	type DrawingObject,
	type GridMetrics,
	type PixelBox,
	type Workbook,
	type Worksheet,
} from '..';
import { isFormControl } from '../read/form-control';
import { calcFormControlSvg } from '../layout/form-control-view';
import { chartPictureDataUrl } from '../../chart/picture-parts';
import { CALC_CONTROL_UNIT } from '../layout/calc-range-control-view';
import { CALC_PRINT_UNIT } from './calc-print';
import { smartArtSvg } from './paint-smart-art';
import { withChartUserShapes } from '../layout/chart-user-shapes';
import { prepareWorksheetPicture } from './paint-picture';

const holdsMember = (node: { member?: unknown; children?: readonly (typeof node)[] }): boolean =>
	!!node.member || (node.children ?? []).some(holdsMember);

export interface WorksheetDrawing {
	/** Placement of the drawn graphic before its own transform. */
	box: PixelBox;
	bounds: PixelBox;
	/** Inset in the Calc drawing grid, when the cell origin is quantized. */
	calcAnchorInset?: number;
	/** Preserve the fractional sheet edge when rounding would clip more of a chart. */
	calcAnchorAtClip?: boolean;
	paint: (page: PdfVectorPage, x: number, y: number, warn: (reason: string) => void) => void;
}

function rotatedBounds(box: PixelBox, rotation: number | undefined): PixelBox {
	if (!rotation) return box;
	const { x: cos, y: sin } = rotateDelta(1, 0, rotation);
	const w = Math.abs(cos) * box.w + Math.abs(sin) * box.h;
	const h = Math.abs(sin) * box.w + Math.abs(cos) * box.h;
	return { x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h };
}

function shapePlacement(
	anchor: PixelBox,
	rotation: number | undefined,
	calcPrint: boolean,
): PixelBox {
	const angle = (((rotation ?? 0) % 180) + 180) % 180;
	const { x, y, w, h } = anchor;
	// Excel writes anchor extents in quarter-turned axes in this angle range.
	const box =
		angle >= 45 && angle < 135 ? { x: x + (w - h) / 2, y: y + (h - w) / 2, w: h, h: w } : anchor;
	if (!calcPrint) return box;
	const snap = calcDrawingCoordinate;
	if (!rotation) return { x: snap(box.x), y: snap(box.y), w: snap(box.w), h: snap(box.h) };
	// Calc rounds the transformed origin and converts the inclusive rectangle's extents separately.
	const rawOrigin = rotateDelta(-box.w / 2, -box.h / 2, -rotation);
	const width = Math.max(CALC_PRINT_UNIT, snap(box.w) - CALC_PRINT_UNIT);
	const height = Math.max(CALC_PRINT_UNIT, snap(box.h) - CALC_PRINT_UNIT);
	const origin = rotateDelta(-width / 2, -height / 2, -rotation);
	return {
		x: snap(box.x + box.w / 2 + rawOrigin.x) - width / 2 - origin.x,
		y: snap(box.y + box.h / 2 + rawOrigin.y) - height / 2 - origin.y,
		w: width,
		h: height,
	};
}

function drawingIsHidden(drawing: DrawingObject) {
	return (
		('hidden' in drawing && drawing.hidden) ||
		(drawing.kind === 'unsupported' && drawing.shape?.hidden)
	);
}

function calcPicturePlacement(
	drawing: Extract<DrawingObject, { kind: 'image' }>,
	box: PixelBox,
): PixelBox {
	// The Calc drawing rectangle has inclusive edges in hundredths of a millimetre.
	const unit = CALC_PRINT_UNIT;
	const inclusive = (length: number) => Math.max(1, length - 1) * unit;
	if (drawing.anchor.to && drawing.fixedExtent) {
		const { cx, cy } = drawing.resized ?? drawing.fixedExtent;
		const size = (emu: number) => inclusive(Math.trunc(emu / (EMU_PER_PIXEL * unit)));
		return { ...box, w: size(cx), h: size(cy) };
	}
	const crop = drawing.crop;
	if (!crop || !(crop.cropLeft || crop.cropTop || crop.cropRight || crop.cropBottom)) return box;
	return {
		x: Math.round(box.x / unit) * unit,
		y: Math.round(box.y / unit) * unit,
		w: inclusive(Math.round(box.w / unit)),
		h: inclusive(Math.round(box.h / unit)),
	};
}

function calcClampedAnchor(
	anchor: DrawingAnchor,
	metrics: GridMetrics,
	displayScale = 1,
): DrawingAnchor {
	const clamp = (marker: DrawingAnchor['from']) => {
		// Calc keeps each marker at least one twip inside the far edge of its cell.
		const twip = EMU_PER_POINT / TWIPS_PER_POINT;
		const maxColOffset = Math.max(0, metrics.colWidth(marker.col) * EMU_PER_PIXEL - twip);
		const maxRowOffset = Math.max(0, metrics.rowHeight(marker.row) * EMU_PER_PIXEL - twip);
		return {
			...marker,
			colOffset: Math.min(marker.colOffset * displayScale, maxColOffset),
			rowOffset: Math.min(marker.rowOffset * displayScale, maxRowOffset),
		};
	};
	return { from: clamp(anchor.from), ...(anchor.to && { to: clamp(anchor.to) }) };
}

/** Calc counts hidden drawings in the print bounds even though it suppresses the artwork. */
export function hiddenDrawingBounds(sheet: Worksheet, metrics: GridMetrics): PixelBox[] {
	const bounds: PixelBox[] = [];
	for (const drawing of sheet.drawings) {
		if (!drawingIsHidden(drawing)) continue;
		const shape = drawing.kind === 'unsupported' ? drawing.shape : undefined;
		const rotation = drawing.kind === 'image' ? drawing.rotation : shape?.rotation;
		const anchor = anchorToPixelBox(sheet, drawing.anchor, metrics);
		const box =
			drawing.kind === 'image'
				? calcPicturePlacement(drawing, anchor)
				: shapePlacement(anchor, shape?.rotation, shape !== undefined);
		if (Number.isFinite(box.x + box.y + box.w + box.h) && box.w > 0 && box.h > 0)
			bounds.push(rotatedBounds(box, rotation));
	}
	return bounds;
}

export async function prepareDrawings(
	workbook: Workbook,
	sheetIndex: number,
	metrics: GridMetrics,
	calc: CalcEngine,
	fonts: PdfFontSet,
	omit: (kind: string, reason: string) => void,
	optimize: PdfOptimizeOptions = {},
	onDownsampled?: () => void,
	calcDisplayScale?: number,
	metafiles?: import('./metafile-pictures').WorksheetMetafiles,
): Promise<WorksheetDrawing[]> {
	const calcPrint = calcDisplayScale !== undefined;
	const sheet = workbook.sheets[sheetIndex]!;
	const refs = createRefEvaluator(workbook, calc, { sheet: sheetIndex });
	const results: WorksheetDrawing[] = [];
	const controls = sheet.drawings.filter(isFormControl);
	const printFont = (family: string) =>
		fonts.prefers(primaryFamily(family)) ? primaryFamily(family) : family;
	const textAscent = (family: string, bold: boolean, italic: boolean) => {
		const name = printFont(family);
		const face = fonts.has(name) ? fonts.pick(name, bold, italic, '')?.font : undefined;
		return face ? face.ascent / face.unitsPerEm : undefined;
	};
	const measureCaption = (text: string, family: string, size: number) => {
		const name = printFont(`${family},Arial,sans-serif`);
		const face = fonts.has(name) ? fonts.pick(name, false, false, '')?.font : undefined;
		return {
			width: staticPdfText(text, { family: name, size }, fonts).width,
			ascent: face ? (face.ascent * size) / face.unitsPerEm : size * 1.08,
			descent: face ? (-face.descent * size) / face.unitsPerEm : size * 0.25,
		};
	};
	for (const drawing of sheet.drawings) {
		if (drawingIsHidden(drawing)) continue;
		if (drawing.kind === 'formControl' && drawing.printObject === false) continue;
		const shape = drawing.kind === 'unsupported' ? drawing.shape : undefined;
		if (shape && holdsMember(shape))
			omit('group', 'Pictures and charts inside a group are not drawn in PDF export.');
		const chart =
			drawing.kind === 'chart'
				? drawing
				: drawing.kind === 'unsupported'
					? drawing.chartEx
					: undefined;
		const anchor =
			calcPrint && drawing.kind === 'formControl' && drawing.legacyAnchor
				? calcClampedAnchor(drawing.legacyAnchor, metrics, calcDisplayScale)
				: calcPrint && chart && drawing.anchor.to
					? calcClampedAnchor(drawing.anchor, metrics)
					: drawing.anchor;
		const rotation = drawing.kind === 'image' ? drawing.rotation : shape?.rotation;
		const fallback = shape?.equationFallbackText;
		const usesCalcAnchorGrid =
			calcPrint && (!!shape?.rotation || (fallback?.autoFit === true && fallback.noWrap === true));
		// Resolve the cell markers on the drawing grid before adding their EMU offsets.
		const anchorMetrics = usesCalcAnchorGrid
			? {
					...metrics,
					colLeft: (col: number) => calcDrawingCoordinate(metrics.colLeft(col)),
					rowTop: (row: number) => calcDrawingCoordinate(metrics.rowTop(row)),
				}
			: metrics;
		const placement = anchorToPixelBox(
			sheet,
			calcPrint && shape?.rotation && anchor.to ? calcClampedAnchor(anchor, anchorMetrics) : anchor,
			anchorMetrics,
		);
		if (calcPrint && drawing.kind === 'formControl' && drawing.controlType === 'groupBox') {
			const { y, h } = placement;
			// The saved group box starts at its frame line. Calc moves the control up
			// half the caption font size before putting the caption above that line.
			const halfFont = (drawing.captionFont?.sizePt ?? 8) * (2 / 3);
			const top = drawing.caption
				? Math.floor(Math.max(0, y - halfFont) / CALC_CONTROL_UNIT) * CALC_CONTROL_UNIT
				: y;
			placement.y = top;
			placement.h = h + (y - top);
		} else if (
			calcPrint &&
			drawing.kind === 'formControl' &&
			(drawing.controlType === 'list' ||
				drawing.controlType === 'dropdown' ||
				drawing.controlType === 'scroll' ||
				drawing.controlType === 'spin')
		) {
			// These controls paint with integer positions on the 720 DPI drawing device.
			const snap = (point: number) =>
				Math.round(point / CALC_CONTROL_UNIT + 1e-7) * CALC_CONTROL_UNIT;
			placement.x = snap(placement.x);
			placement.y = snap(placement.y);
		}
		const box =
			calcPrint && drawing.kind === 'image'
				? calcPicturePlacement(drawing, placement)
				: shapePlacement(placement, shape?.rotation, calcPrint && shape !== undefined);
		if (!(box.w > 0 && box.h > 0) || !Number.isFinite(box.x + box.y + box.w + box.h)) continue;
		if (drawing.kind === 'image') {
			const paint = await prepareWorksheetPicture(
				drawing,
				workbook.source?.parts,
				box,
				fonts,
				optimize,
				onDownsampled,
				calcPrint,
				metafiles,
			);
			if (paint) results.push({ box, bounds: rotatedBounds(box, rotation), paint });
			else omit('picture', 'A worksheet picture could not be decoded.');
			continue;
		}
		if (chart || shape || drawing.kind === 'smartArt' || drawing.kind === 'formControl') {
			const view = chart && chartView(workbook, sheetIndex, chart, refs, calcPrint);
			const usesChartGrid =
				calcPrint &&
				(view?.type === 'histogram' || view?.type === 'treemap' || view?.type === 'sunburst');
			if (usesChartGrid) {
				const bias = (value: number) => calcDrawingCoordinate(value) - value;
				const dx = bias(metrics.colLeft(anchor.from.col));
				const dy = bias(metrics.rowTop(anchor.from.row));
				box.x = calcDrawingCoordinate(box.x + dx);
				box.y = calcDrawingCoordinate(box.y + dy);
				if (anchor.to) {
					box.w = Math.max(
						CALC_PRINT_UNIT,
						calcDrawingCoordinate(box.w + bias(metrics.colLeft(anchor.to.col)) - dx),
					);
					box.h = Math.max(
						CALC_PRINT_UNIT,
						calcDrawingCoordinate(box.h + bias(metrics.rowTop(anchor.to.row)) - dy),
					);
				}
			}
			let markup: string | undefined;
			let drawingNotes: string[] = [];
			let controlDrawing: ReturnType<typeof calcFormControlSvg>;
			if (view?.supported) {
				if (calcPrint && calcChartPlaceholder(view.type))
					omit(
						'chart',
						`The Calc print profile displays a placeholder for the ${view.type} series.`,
					);
				const chartSvg = renderChartSvg(view, box.w, box.h, {
					...(calcPrint
						? {
								calcPrint,
								defaultFontFamily: workbookFontFamily(workbook.theme?.minorFont),
								measureText: pdfCssTextWidth(fonts),
								measureLegendText: pdfCssTextWidth(fonts, printFont),
								measurePrintFont: pdfCssFontMetrics(fonts, printFont),
							}
						: {}),
				});
				// The shapes laid over the chart (`c:userShapes`) print over it, as Excel prints them.
				markup = withChartUserShapes(chartSvg, chart?.userShapes, box.w, box.h, {
					theme: workbook.theme,
					idPrefix: `xcu${results.length}_`,
				});
			} else if (shape)
				markup = shapeSvg(shape, box.w, box.h, {
					theme: workbook.theme,
					...(calcPrint && { calcPrint, textAscent }),
					picture: (partName) => {
						const bytes = workbook.source?.parts.get(partName);
						const href = bytes && chartPictureDataUrl(partName, bytes);
						return href ? { href } : undefined;
					},
				});
			else if (drawing.kind === 'smartArt') {
				const anchor = anchorToPixelBox(
					sheet,
					drawing.anchor,
					createGridMetrics(sheet, { zoom: 100 }),
				);
				({ markup, notes: drawingNotes } = smartArtSvg(
					drawing,
					box,
					anchor,
					workbook.theme,
					calcPrint ? textAscent : undefined,
					calcPrint,
				));
			} else if (drawing.kind === 'formControl' && drawing.activeX) {
				// An ActiveX control prints as the picture Excel saved for it.
				const part = drawing.preview?.partName;
				const bytes = part ? workbook.source?.parts.get(part) : undefined;
				const href =
					part && bytes && (await controlPreviewDataUrl(part, bytes, box.w * 2, box.h * 2));
				if (href) markup = controlPreviewSvg(drawing, href, box.w, box.h);
			} else if (drawing.kind === 'formControl') {
				const { state } = controlStateIn(workbook, sheetIndex, controls, drawing);
				const items = controlListItems(workbook, sheetIndex, drawing);
				if (calcPrint)
					controlDrawing = calcFormControlSvg(
						drawing,
						state,
						box,
						calcDisplayScale,
						items,
						measureCaption,
					);
				markup = controlDrawing?.markup ?? formControlSvg(drawing, state, box.w, box.h, { items });
			}
			const svg = markup && (await parseSvgMarkup(markup));
			const kind = chart ? 'chart' : shape ? 'shape' : drawing.kind;
			if (!svg) {
				omit(kind, 'The worksheet drawing could not be rendered.');
				continue;
			}
			const images = new Map<string, PdfImageResource>();
			for (const href of collectSvgImages(svg)) {
				const image = pdfDataPictureResource(href);
				if (image) images.set(href, image);
			}
			results.push({
				box,
				bounds: rotatedBounds(box, shape?.rotation),
				...(usesChartGrid
					? { calcAnchorInset: 0, calcAnchorAtClip: true }
					: usesCalcAnchorGrid && { calcAnchorInset: shape?.rotation ? 0 : CALC_PRINT_UNIT }),
				paint(page, x, y, warn) {
					page.save();
					page.concat([1, 0, 0, 1, x, y]);
					const result = drawSvgLayers(
						page,
						svg,
						images,
						fonts,
						1,
						calcPrint && (chart || shape || drawing.kind === 'smartArt') ? printFont : undefined,
					);
					if (controlDrawing?.captions.length) {
						page.fillColor(0, 0, 0);
						for (const caption of controlDrawing.captions) {
							const text = staticPdfText(
								caption.text,
								{
									family: printFont(caption.family),
									size: caption.size,
									glyphPositionUnit: controlDrawing.glyphPositionUnit,
									roundGlyphPositions: true,
								},
								fonts,
							);
							if (text.missingGlyphs) warn('Some form control characters have no available font.');
							text.paint(page, caption.x, caption.y);
						}
					}
					page.restore();
					for (const reason of result.omitted) omit(kind, reason);
					for (const note of drawingNotes) warn(note);
					for (const note of result.notes) warn(note);
				},
			});
			continue;
		}
		omit(drawing.kind, 'The worksheet drawing type is unsupported in PDF export.');
	}
	return results;
}
