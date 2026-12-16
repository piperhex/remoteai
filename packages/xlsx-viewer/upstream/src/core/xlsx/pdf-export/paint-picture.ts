import { pngChunks } from '../../drawingml/raster-decode';
import { rotateDelta } from '../../geometry/element-transform';
import {
	collectSvgImages,
	drawSvgSubtree,
	optimizePdfPicture,
	parseSvgMarkup,
	pdfDataPictureResource,
	PdfFallback,
	pdfPictureResource,
	PDF_SVG_NOTES,
	viewBoxMatrix,
	type PdfFontSet,
	type PdfImageResource,
	type PdfOptimizeOptions,
} from '../../pdf/write';
import type { PixelBox } from '../layout/anchors';
import type { DrawingObject } from '../model';
import { CALC_PRINT_UNIT } from './calc-print';
import type { WorksheetDrawing } from './paint-drawing';

function calcPngSize(bytes: Uint8Array, image: PdfImageResource) {
	if (bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47)
		return undefined;
	let naturalWidth = image.width / CALC_PRINT_UNIT;
	let naturalHeight = image.height / CALC_PRINT_UNIT;
	const density = pngChunks(bytes).find(({ type }) => type === 'pHYs')?.data;
	if (density?.length === 9 && density[8] === 1) {
		const view = new DataView(density.buffer, density.byteOffset, density.byteLength);
		const x = view.getUint32(0);
		const y = view.getUint32(4);
		if (x && y) {
			naturalWidth = (image.width * 100_000) / x;
			naturalHeight = (image.height * 100_000) / y;
		}
	}
	return { width: Math.round(naturalWidth), height: Math.round(naturalHeight) };
}

export async function prepareWorksheetPicture(
	drawing: Extract<DrawingObject, { kind: 'image' }>,
	parts: ReadonlyMap<string, Uint8Array> | undefined,
	box: PixelBox,
	fonts: PdfFontSet,
	optimize: PdfOptimizeOptions,
	onDownsampled?: () => void,
	calcPrint = false,
	metafiles?: import('./metafile-pictures').WorksheetMetafiles,
): Promise<WorksheetDrawing['paint'] | undefined> {
	const vector = parts?.get(drawing.svgPartName ?? drawing.partName);
	let svg =
		vector && (drawing.svgPartName || drawing.contentType === 'image/svg+xml')
			? await parseSvgMarkup(new TextDecoder().decode(vector))
			: undefined;
	if (svg && !svg.hasAttribute('viewBox')) {
		const width = Number(svg.getAttribute('width'));
		const height = Number(svg.getAttribute('height'));
		if (Number.isFinite(width + height) && width > 0 && height > 0)
			svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
		else svg = undefined;
	}
	const images = new Map<string, PdfImageResource>();
	if (svg) {
		for (const href of collectSvgImages(svg)) {
			const image = pdfDataPictureResource(href);
			if (image) images.set(href, image);
		}
	}
	const bytes = parts?.get(drawing.partName);
	let image = bytes && pdfPictureResource(bytes);
	if (!svg && !image && bytes) image = await metafiles?.prepare(bytes, box.w, box.h);
	if (!svg && !image) return undefined;
	const crop = drawing.crop;
	// Calc stores PNG crop edges in whole hundredths of a millimetre of the source image.
	const naturalSize =
		calcPrint && crop && bytes && image && !svg ? calcPngSize(bytes, image) : undefined;
	let downsampled = false;
	if (image && optimize.optimizeFor === 'minimumSize') {
		const optimized = await optimizePdfPicture(image, box.w, box.h, optimize);
		image = optimized.resource;
		downsampled = optimized.downsampled;
	}
	const quantize = (fraction: number | undefined, size: number | undefined) => {
		const value = fraction ?? 0;
		return size ? (Math.sign(value) * Math.round(Math.abs(value) * size)) / size : value;
	};
	const left = quantize(crop?.cropLeft, naturalSize?.width);
	const top = quantize(crop?.cropTop, naturalSize?.height);
	const right = quantize(crop?.cropRight, naturalSize?.width);
	const bottom = quantize(crop?.cropBottom, naturalSize?.height);
	const width = box.w / Math.max(0.01, 1 - left - right);
	const height = box.h / Math.max(0.01, 1 - top - bottom);
	return (page, x, y, warn) => {
		if (drawing.effects?.length || drawing.shadow || drawing.line)
			warn('Some worksheet picture effects were left out.');
		page.save();
		if (drawing.rotation || drawing.flipH || drawing.flipV) {
			const { x: cos, y: sin } = rotateDelta(1, 0, -(drawing.rotation ?? 0));
			const flipX = drawing.flipH ? -1 : 1;
			const flipY = drawing.flipV ? -1 : 1;
			page.concat([
				cos * flipX,
				sin * flipX,
				-sin * flipY,
				cos * flipY,
				x + box.w / 2,
				y + box.h / 2,
			]);
			x = -box.w / 2;
			y = -box.h / 2;
		}
		page.rect(x, y, box.w, box.h);
		page.op('W n');
		if (svg) {
			try {
				page.paint(() => {
					page.save();
					page.concat([1, 0, 0, 1, x - left * width, y - top * height]);
					page.concat(viewBoxMatrix(svg, width, height));
					for (const note of drawSvgSubtree(page, svg, images, fonts)) warn(PDF_SVG_NOTES[note]);
					page.restore();
				});
				page.restore();
				return;
			} catch (error) {
				if (!(error instanceof PdfFallback)) throw error;
				if (!image) warn(`A worksheet SVG picture was left out (${error.message}).`);
			}
		}
		if (image) {
			page.concat([width, 0, 0, -height, x - left * width, y - top * height + height]);
			page.drawImage(image);
			if (downsampled) {
				onDownsampled?.();
				downsampled = false;
			}
		}
		page.restore();
	};
}
