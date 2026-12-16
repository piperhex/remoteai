import type { SvgNode } from 'emf-converter';
import { decodeBase64 } from '../digest';
import { inspectRasterImageStructure, RASTER_IMAGE_LIMITS } from './raster-image';

/**
 * EMF and WMF pictures for the headless PDF exports: a bounded replay through `emf-converter`,
 * as vectors when the caller can draw the converter's SVG, otherwise as pixels.
 */

/** Limits of one metafile replay. */
export const METAFILE_PICTURE_OPTIONS = {
	dpiScale: 1,
	maxWidth: 2048,
	maxHeight: 2048,
	maxCanvasDimension: 2048,
	maxRecords: 12_000,
	timeoutMs: 3000,
};

// A scanned page can carry several MiB in one DIB record. Bound the input separately
// from the replay's record count, canvas size and deadline.
const MAX_EMF_BYTES = 16 * 1024 * 1024;
const MAX_WMF_BYTES = 2 * 1024 * 1024;
const MAX_SVG_MARKUP = 4 * 1024 * 1024;
// Encoded bytes externalized from XML for a single picture; image dimensions still go
// through the PDF writers' ordinary raster decoders and limits.
const MAX_SVG_RASTER_DATA = 8 * 1024 * 1024;
const RASTER_HREF = /^data:(image\/(?:png|jpeg));base64,/u;

export interface MetafileSvgImage {
	mime: string;
	bytes: Uint8Array;
}
export type MetafileSvgImages = ReadonlyMap<string, MetafileSvgImage>;

/** Separate bitmaps in the converter-owned tree before serializing vector geometry and text. */
export function prepareMetafileSvg(
	tree: SvgNode,
	toMarkup: (tree: SvgNode) => string,
	idPrefix: string,
	limits = {
		markup: MAX_SVG_MARKUP,
		raster: MAX_SVG_RASTER_DATA,
		pixels: RASTER_IMAGE_LIMITS.maxPixels,
	},
): { markup: string; images: MetafileSvgImages } | undefined {
	const images = new Map<string, MetafileSvgImage>();
	const pending = [tree];
	const prefix = idPrefix.replace(/[^\w-]/gu, '');
	let rasterLength = 0;
	let pixels = 0;
	while (pending.length) {
		const node = pending.pop()!;
		if (node.children) for (const child of node.children) pending.push(child);
		const href = node.attrs.href;
		if (node.tag !== 'image' || typeof href !== 'string') continue;
		const match = RASTER_HREF.exec(href);
		if (!match) continue;
		const base64 = href.slice(match[0].length);
		rasterLength += base64.length;
		if (rasterLength > limits.raster) return undefined;
		const key = `data:image/x-ooxml-pdf-metafile-raster,${prefix}${images.size}`;
		const mime = match[1]!;
		const decoded = decodeBase64(base64);
		if (!decoded) return undefined;
		const bytes = stripEmfPngPadding(decoded, mime);
		// Check the total retained bitmap footprint before the PDF writer decodes pixels.
		try {
			const info = inspectRasterImageStructure(bytes, RASTER_IMAGE_LIMITS, {
				allowPngMetadataErrors: true,
			});
			pixels += info.pixelWidth * info.pixelHeight;
			if (info.mimeType !== mime || pixels > limits.pixels) return undefined;
		} catch {
			return undefined;
		}
		images.set(key, { mime, bytes });
		node.attrs.href = key;
	}
	const markup = toMarkup(tree);
	return markup.length <= limits.markup ? { markup, images } : undefined;
}

const PNG_IEND = [0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];

/** A metafile replayed into pixels: 8-bit RGBA, `width * height * 4` bytes. */
export interface MetafileRaster {
	width: number;
	height: number;
	rgba: Uint8Array | Uint8ClampedArray;
}

export interface MetafilePictureRequest<T> {
	/** The drawn size, in CSS pixels: the raster replay is bounded by it. */
	width: number;
	height: number;
	/** Font files the raster replay may draw text with. */
	fonts?: readonly Uint8Array[];
	/** Prefix of the ids in the converter's SVG, so several drawings can share a document. */
	idPrefix: string;
	/**
	 * Prepares the converter's SVG for drawing, or returns undefined to fall back to pixels.
	 * Called with `pathClips: false` first; when the pixel replay gives nothing either, it is
	 * called again with `pathClips: true`, so a drawing clipped by paths is not lost.
	 */
	vector?: (
		markup: string,
		options: { pathClips: boolean; images: MetafileSvgImages },
	) => Promise<T | undefined>;
}

/** Whether `bytes` start like an EMF, a WMF or a placeable WMF within the replay's size limit. */
export function isMetafilePicture(bytes: Uint8Array): boolean {
	if (bytes.byteLength < 18 || bytes.byteLength > MAX_EMF_BYTES) return false;
	const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	if (
		bytes.byteLength >= 88 &&
		header.getUint32(0, true) === 1 &&
		header.getUint32(40, true) === 0x464d4520
	)
		return header.getUint32(52, true) <= METAFILE_PICTURE_OPTIONS.maxRecords;
	if (bytes.byteLength > MAX_WMF_BYTES) return false;
	const offset = header.getUint32(0, true) === 0x9ac6cdd7 ? 22 : 0;
	if (bytes.length < offset + 18) return false;
	const type = header.getUint16(offset, true);
	const version = header.getUint16(offset + 4, true);
	const length = header.getUint32(offset + 6, true) * 2;
	return (
		(type === 1 || type === 2) &&
		header.getUint16(offset + 2, true) === 9 &&
		(version === 0x0100 || version === 0x0300) &&
		length >= 18 &&
		length <= bytes.length - offset
	);
}

/**
 * Replays an EMF or WMF picture: as the caller's prepared vectors when `vector` accepts the
 * converter's SVG, otherwise as pixels at the drawn size. Undefined for input that is not a
 * metafile, is over budget, or that the converter cannot read.
 */
export async function convertMetafilePicture<T>(
	bytes: Uint8Array,
	request: MetafilePictureRequest<T>,
): Promise<{ vector: T } | { raster: MetafileRaster } | undefined> {
	if (!isMetafilePicture(bytes)) return undefined;
	try {
		const {
			convertMetafileToSvgTree,
			convertMetafileToImageData,
			getMetafileInfo,
			svgTreeToString,
		} = await import('emf-converter');
		let svg: ReturnType<typeof prepareMetafileSvg>;
		if (request.vector) {
			const info = await getMetafileInfo(bytes, {
				maxRecords: METAFILE_PICTURE_OPTIONS.maxRecords,
			});
			const records = info?.recordTypes;
			// These operations read the pixels already painted by earlier records.
			const needsReadback =
				records?.EMR_EXTFLOODFILL ||
				records?.META_FLOODFILL ||
				records?.META_EXTFLOODFILL ||
				records?.EMR_INVERTRGN ||
				records?.META_INVERTREGION;
			const tree =
				!needsReadback &&
				(await convertMetafileToSvgTree(bytes, {
					...METAFILE_PICTURE_OPTIONS,
					// The converter includes its first SVG backend load in the replay deadline.
					timeoutMs: 5000,
					includeSize: true,
					exactRasterOps: false,
					idPrefix: request.idPrefix,
				}));
			svg = tree ? prepareMetafileSvg(tree, svgTreeToString, request.idPrefix) : undefined;
			if (svg) {
				const vector = await request.vector(svg.markup, { pathClips: false, images: svg.images });
				if (vector !== undefined) return { vector };
			}
		}
		// The converter can paint things like hatch brushes that a PDF SVG writer cannot.
		// Device-coordinate bounds can be much larger than the printed picture. Replaying at
		// the picture's display size bounds per-record raster work.
		const raster = await convertMetafileToImageData(bytes, {
			...METAFILE_PICTURE_OPTIONS,
			maxWidth: Math.min(METAFILE_PICTURE_OPTIONS.maxWidth, Math.max(1, Math.ceil(request.width))),
			maxHeight: Math.min(
				METAFILE_PICTURE_OPTIONS.maxHeight,
				Math.max(1, Math.ceil(request.height)),
			),
			...(request.fonts?.length ? { fonts: [...request.fonts] } : {}),
		});
		if (raster)
			return { raster: { width: raster.width, height: raster.height, rgba: raster.data } };
		// Clip paths are approximated as vectors, which still beats a missing picture.
		const vector =
			svg &&
			request.vector &&
			(await request.vector(svg.markup, {
				pathClips: true,
				images: svg.images,
			}));
		if (vector) return { vector };
	} catch {
		// Invalid, unsupported or over-budget input.
	}
	return undefined;
}

/** GDI+ can pad PNG data in EMF records to four bytes after IEND. */
export function stripEmfPngPadding(bytes: Uint8Array, mime: string): Uint8Array {
	if (mime !== 'image/png' || bytes.length % 4 !== 0) return bytes;
	let end = bytes.length;
	while (end > bytes.length - 3 && bytes[end - 1] === 0) end--;
	return end < bytes.length &&
		PNG_IEND.every((byte, index) => bytes[end - PNG_IEND.length + index] === byte)
		? bytes.subarray(0, end)
		: bytes;
}
