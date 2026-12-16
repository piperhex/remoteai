import { decodeInspectedJpeg } from './jpeg-raster';
import { decodeInspectedPng, type DecodedRaster } from './raster-decode';
import { encodePng } from './raster-encode';
import { inspectRasterImageStructure, RASTER_IMAGE_LIMITS, type ImageLimits } from './raster-image';

/** Host-supplied raster codec for headless picture compression (optional; core falls back to pure JS). */
export interface RasterPictureCodec {
	decode?(
		bytes: Uint8Array,
		mimeType: string,
	): Promise<DecodedRaster | undefined> | DecodedRaster | undefined;
	encode?(
		raster: DecodedRaster,
		format: 'image/jpeg' | 'image/png',
		quality: number,
	): Promise<Uint8Array | undefined> | Uint8Array | undefined;
}

export interface CompressRasterOptions {
	/** Maximum target width in pixels (never upscales). */
	maxWidthPx: number;
	/** Maximum target height in pixels (never upscales). */
	maxHeightPx: number;
	/** Fractional crop edges `[left, top, right, bottom]` in `0..1`. */
	crop?: readonly [left: number, top: number, right: number, bottom: number];
	/** Crop pixels out of the stored image when `crop` is positive. */
	deleteCrop?: boolean;
	/** JPEG quality in `0.1..1` (default `0.85`). */
	jpegQuality?: number;
	/** Pixel and byte limits. */
	limits?: ImageLimits;
	/** Optional host decoder/encoder (e.g. sharp, canvas) for faster native processing. */
	codec?: RasterPictureCodec;
	/** Keep the re-encoded image even if it is not smaller than the input (e.g. PDF downsampling). */
	allowLarger?: boolean;
}

export type CompressRasterOutcome =
	| {
			status: 'compressed';
			bytes: Uint8Array;
			mimeType: 'image/jpeg' | 'image/png';
			width: number;
			height: number;
			widthBefore: number;
			heightBefore: number;
			deletedCrop: boolean;
	  }
	| {
			status: 'skipped';
			reason: 'vector' | 'animated-gif' | 'unsupported' | 'over-limit' | 'not-smaller';
	  };

/** True when a GIF stream contains more than one image descriptor (animated). */
export function isAnimatedGif(bytes: Uint8Array): boolean {
	if (bytes.length < 14) return false;
	if (bytes[0] !== 0x47 || bytes[1] !== 0x49 || bytes[2] !== 0x46 || bytes[3] !== 0x38)
		return false;
	let pos = 13;
	const packed = bytes[10]!;
	if (packed & 0x80) pos += 3 * (1 << ((packed & 7) + 1));
	let frames = 0;
	while (pos < bytes.length) {
		const b = bytes[pos++]!;
		if (b === 0x3b) break;
		if (b === 0x2c) {
			frames++;
			if (frames > 1) return true;
			if (pos + 9 > bytes.length) break;
			const lct = bytes[pos + 8]!;
			pos += 9;
			if (lct & 0x80) pos += 3 * (1 << ((lct & 7) + 1));
			pos++; // LZW min code size
			while (pos < bytes.length) {
				const len = bytes[pos++]!;
				if (len === 0) break;
				pos += len;
			}
		} else if (b === 0x21) {
			pos++; // label
			while (pos < bytes.length) {
				const len = bytes[pos++]!;
				if (len === 0) break;
				pos += len;
			}
		} else {
			break;
		}
	}
	return false;
}

/** True if the alpha plane contains any non-opaque pixel (`< 255`). */
export function hasTransparency(alpha: Uint8Array | undefined): boolean {
	if (!alpha) return false;
	for (let i = 0; i < alpha.length; i++) {
		if (alpha[i]! < 255) return true;
	}
	return false;
}

/**
 * Area-averaging (box filter) crop and downsample for RGB + optional alpha planes.
 * Never upscales beyond the cropped source dimensions.
 */
export function resampleRaster(
	raster: DecodedRaster,
	maxWidthPx: number,
	maxHeightPx: number,
	crop?: readonly [left: number, top: number, right: number, bottom: number],
	deleteCrop = false,
): { raster: DecodedRaster; deletedCrop: boolean } {
	const [left = 0, top = 0, right = 0, bottom = 0] = crop ?? [];
	const canCrop =
		deleteCrop &&
		crop !== undefined &&
		left >= 0 &&
		top >= 0 &&
		right >= 0 &&
		bottom >= 0 &&
		left + right < 0.99 &&
		top + bottom < 0.99 &&
		(left > 0 || top > 0 || right > 0 || bottom > 0);

	const srcX0 = canCrop ? Math.floor(left * raster.width) : 0;
	const srcY0 = canCrop ? Math.floor(top * raster.height) : 0;
	const srcW = canCrop ? Math.max(1, Math.round((1 - left - right) * raster.width)) : raster.width;
	const srcH = canCrop
		? Math.max(1, Math.round((1 - top - bottom) * raster.height))
		: raster.height;
	const clampedW = Math.min(srcW, raster.width - srcX0);
	const clampedH = Math.min(srcH, raster.height - srcY0);

	const scale = Math.min(
		1,
		maxWidthPx > 0 ? maxWidthPx / clampedW : 1,
		maxHeightPx > 0 ? maxHeightPx / clampedH : 1,
	);
	const dstW = Math.max(1, Math.round(clampedW * scale));
	const dstH = Math.max(1, Math.round(clampedH * scale));

	if (!canCrop && dstW === raster.width && dstH === raster.height) {
		return { raster, deletedCrop: false };
	}

	const rgb = new Uint8Array(dstW * dstH * 3);
	const alpha = raster.alpha ? new Uint8Array(dstW * dstH) : undefined;
	const xRatio = clampedW / dstW;
	const yRatio = clampedH / dstH;

	for (let dy = 0; dy < dstH; dy++) {
		const yStart = srcY0 + Math.floor(dy * yRatio);
		const yEnd = Math.min(
			srcY0 + clampedH,
			Math.max(yStart + 1, srcY0 + Math.ceil((dy + 1) * yRatio)),
		);
		for (let dx = 0; dx < dstW; dx++) {
			const xStart = srcX0 + Math.floor(dx * xRatio);
			const xEnd = Math.min(
				srcX0 + clampedW,
				Math.max(xStart + 1, srcX0 + Math.ceil((dx + 1) * xRatio)),
			);
			let r = 0;
			let g = 0;
			let b = 0;
			let a = 0;
			let count = 0;
			for (let sy = yStart; sy < yEnd; sy++) {
				const rowBase = sy * raster.width;
				for (let sx = xStart; sx < xEnd; sx++) {
					const idx = rowBase + sx;
					r += raster.rgb[idx * 3]!;
					g += raster.rgb[idx * 3 + 1]!;
					b += raster.rgb[idx * 3 + 2]!;
					if (raster.alpha) a += raster.alpha[idx]!;
					count++;
				}
			}
			const outIdx = dy * dstW + dx;
			rgb[outIdx * 3] = Math.round(r / count);
			rgb[outIdx * 3 + 1] = Math.round(g / count);
			rgb[outIdx * 3 + 2] = Math.round(b / count);
			if (alpha) alpha[outIdx] = Math.round(a / count);
		}
	}

	return {
		raster: { width: dstW, height: dstH, rgb, ...(alpha ? { alpha } : {}) },
		deletedCrop: canCrop,
	};
}

/** Encode 8-bit interleaved RGB samples as JPEG using `jpeg-js`. */
export async function encodeJpeg(
	width: number,
	height: number,
	rgb: Uint8Array,
	quality = 0.85,
): Promise<Uint8Array> {
	const imported = await import('jpeg-js');
	const encoder = ('default' in imported ? imported.default : imported) as typeof import('jpeg-js');
	const rgba = new Uint8Array(width * height * 4);
	for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
		rgba[j] = rgb[i]!;
		rgba[j + 1] = rgb[i + 1]!;
		rgba[j + 2] = rgb[i + 2]!;
		rgba[j + 3] = 255;
	}
	const q = Math.max(10, Math.min(100, Math.round(quality * 100)));
	const out = encoder.encode({ data: rgba, width, height }, q);
	return new Uint8Array(out.data.buffer, out.data.byteOffset, out.data.byteLength);
}

/**
 * Downsample, optionally crop, and re-encode a raster picture (PNG or JPEG).
 * Opaque pictures re-encode as JPEG; transparent pictures stay PNG; vectors and animated GIFs skip.
 */
export async function compressRasterImage(
	bytes: Uint8Array,
	mimeHint: string,
	options: CompressRasterOptions,
): Promise<CompressRasterOutcome> {
	const lower = mimeHint.toLowerCase();
	if (
		lower.includes('svg') ||
		lower.includes('emf') ||
		lower.includes('wmf') ||
		lower.includes('pict')
	) {
		return { status: 'skipped', reason: 'vector' };
	}
	if (lower === 'image/gif' || (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)) {
		if (isAnimatedGif(bytes)) return { status: 'skipped', reason: 'animated-gif' };
		return { status: 'skipped', reason: 'unsupported' };
	}
	const limits = options.limits ?? RASTER_IMAGE_LIMITS;
	if (bytes.byteLength > limits.maxImageBytes) {
		return { status: 'skipped', reason: 'over-limit' };
	}

	let info;
	try {
		info = inspectRasterImageStructure(bytes, limits, { allowPngMetadataErrors: true });
	} catch (err) {
		const code = (err as { code?: string })?.code;
		if (code === 'image-limit') return { status: 'skipped', reason: 'over-limit' };
		return { status: 'skipped', reason: 'unsupported' };
	}

	if (info.mimeType !== 'image/png' && info.mimeType !== 'image/jpeg') {
		return { status: 'skipped', reason: 'unsupported' };
	}

	let decoded: DecodedRaster | undefined;
	if (options.codec?.decode) {
		decoded = await options.codec.decode(bytes, info.mimeType);
	}
	if (!decoded) {
		try {
			decoded =
				info.mimeType === 'image/png'
					? decodeInspectedPng(bytes, info)
					: await decodeInspectedJpeg(bytes, info);
		} catch {
			return { status: 'skipped', reason: 'unsupported' };
		}
	}
	if (!decoded) return { status: 'skipped', reason: 'unsupported' };

	const { raster, deletedCrop } = resampleRaster(
		decoded,
		options.maxWidthPx,
		options.maxHeightPx,
		options.crop,
		options.deleteCrop,
	);
	const transparent = hasTransparency(raster.alpha);
	const targetMime: 'image/jpeg' | 'image/png' = transparent ? 'image/png' : 'image/jpeg';
	const quality = options.jpegQuality ?? 0.85;

	let encoded = options.codec?.encode
		? await options.codec.encode(raster, targetMime, quality)
		: undefined;
	if (!encoded) {
		encoded =
			targetMime === 'image/jpeg'
				? await encodeJpeg(raster.width, raster.height, raster.rgb, quality)
				: encodePng(raster.width, raster.height, raster.rgb, raster.alpha);
	}

	if (!options.allowLarger && encoded.byteLength >= bytes.byteLength) {
		return { status: 'skipped', reason: 'not-smaller' };
	}

	return {
		status: 'compressed',
		bytes: encoded,
		mimeType: targetMime,
		width: raster.width,
		height: raster.height,
		widthBefore: info.pixelWidth,
		heightBefore: info.pixelHeight,
		deletedCrop,
	};
}
