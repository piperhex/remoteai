/**
 * TIFF decoding: the strips `inspectTiff` validated, to RGB and alpha planes or a PNG. Kept out
 * of `tiff-picture.ts` so a document without a TIFF picture never loads it.
 *
 * @module drawingml/tiff-decode
 */
import type { DecodedRaster } from './raster-decode';
import { encodePng } from './raster-encode';
import { decodeFloatTiff, decodeLabTiff, decodeYcbcrTiff } from './tiff-color';
import {
	readTiffSegment,
	reverseTiffBits,
	undoTiffFloatPredictor,
	undoTiffPredictor,
} from './tiff-compression';
import type { TiffPicture } from './tiff-picture';

/** Decode validated strips into the packed samples of the first image. */
function decodeTiffStrips(picture: TiffPicture): Uint8Array {
	const { pixelHeight, stride, samples, tiles, planar, ycbcrSubsampling } = picture;
	const subY = ycbcrSubsampling && !planar ? ycbcrSubsampling[1] : 1;
	const height = Math.ceil(pixelHeight / subY);
	const data = new Uint8Array(stride * height);
	const planeCount = planar ? samples : 1;
	const planeStride = stride / planeCount;
	const perPlane = picture.strips.length / planeCount;
	const depth = picture.bits[0]!;
	const sampleSize = depth === 32 ? 4 : depth === 16 ? 2 : 1;
	const rowsPerStrip = tiles?.rows ?? picture.strips[0]!.decodedSize / planeStride;
	let at = 0;
	for (const [index, { encoded, decodedSize }] of picture.strips.entries()) {
		const output =
			tiles || planar ? new Uint8Array(decodedSize) : data.subarray(at, at + decodedSize);
		readTiffSegment(encoded, decodedSize, picture.compression, picture.fax, output);
		const pitch = tiles?.stride ?? planeStride;
		if (picture.predictor === 2)
			undoTiffPredictor(output, pitch, planar ? 1 : samples, picture.littleEndian);
		else if (picture.predictor === 3)
			undoTiffFloatPredictor(output, pitch, planar ? 1 : samples, picture.littleEndian ?? true);
		if (tiles || planar) {
			const across = tiles?.across ?? 1;
			const block = index % perPlane;
			const left = (block % across) * pitch;
			const top = Math.floor(block / across) * rowsPerStrip;
			const columns = Math.min(pitch, planeStride - left);
			const rows = Math.min(decodedSize / pitch, height - top);
			const plane = Math.floor(index / perPlane);
			for (let y = 0; y < rows; y++) {
				const dest = (top + y) * stride + left * planeCount;
				if (planar) {
					for (let x = 0; x < columns; x += sampleSize)
						for (let b = 0; b < sampleSize; b++)
							data[dest + x * samples + plane * sampleSize + b] = output[y * pitch + x + b]!;
				} else data.set(output.subarray(y * pitch, y * pitch + columns), dest);
			}
		}
		at += decodedSize;
	}
	if (picture.reverseBits) reverseTiffBits(data);
	return data;
}

function decodeTiffSamples(picture: TiffPicture, data: Uint8Array): DecodedRaster {
	const {
		pixelWidth: width,
		pixelHeight: height,
		photometric,
		samples,
		littleEndian,
		sampleFormat,
	} = picture;
	if (sampleFormat === 3) {
		return decodeFloatTiff(
			width,
			height,
			data,
			photometric,
			samples,
			picture.alpha,
			littleEndian ?? true,
		);
	}
	if (photometric === 6 && picture.ycbcrSubsampling) {
		return decodeYcbcrTiff(width, height, data, picture.ycbcrSubsampling, !!picture.planar);
	}
	if (photometric === 8 || photometric === 9) {
		return decodeLabTiff(width, height, data, photometric, samples, picture.alpha, littleEndian);
	}
	const pixels = width * height;
	const rgb = new Uint8Array(pixels * 3);
	const baseChannels = photometric === 5 ? 4 : photometric === 2 ? 3 : 1;
	const hasAlpha = samples > baseChannels && (picture.alpha === 1 || picture.alpha === 2);
	const alpha = hasAlpha ? new Uint8Array(pixels) : undefined;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const wide = littleEndian !== undefined;
	const signed = sampleFormat === 2;
	const max = wide ? 65535 : 255;
	const read = signed
		? wide
			? (i: number) => view.getInt16(i * 2, littleEndian) + 32768
			: (i: number) => ((data[i]! << 24) >> 24) + 128
		: wide
			? (i: number) => view.getUint16(i * 2, littleEndian)
			: (i: number) => data[i]!;
	for (let pixel = 0; pixel < pixels; pixel++) {
		const at = pixel * samples;
		const a = alpha ? read(at + baseChannels) : max;
		if (alpha) alpha[pixel] = Math.round((a * 255) / max);
		const invAlpha = picture.alpha === 1 && a > 0 ? max / a : 1;
		if (photometric === 5) {
			const c = read(at) / max;
			const m = read(at + 1) / max;
			const y = read(at + 2) / max;
			const k = read(at + 3) / max;
			const invK = 1 - k;
			rgb[pixel * 3] = Math.min(255, Math.round(255 * (1 - c) * invK * invAlpha));
			rgb[pixel * 3 + 1] = Math.min(255, Math.round(255 * (1 - m) * invK * invAlpha));
			rgb[pixel * 3 + 2] = Math.min(255, Math.round(255 * (1 - y) * invK * invAlpha));
			continue;
		}
		const scale = (255 / max) * invAlpha;
		for (let channel = 0; channel < 3; channel++) {
			const sample = read(at + (baseChannels === 1 ? 0 : channel));
			rgb[pixel * 3 + channel] = Math.min(
				255,
				Math.round((photometric === 0 ? max - sample : sample) * scale),
			);
		}
	}
	return { width, height, rgb, ...(alpha ? { alpha } : {}) };
}

function decodeIndexedTiff(picture: TiffPicture, data: Uint8Array): DecodedRaster {
	const { pixelWidth: width, pixelHeight: height, stride, photometric, palette } = picture;
	const depth = picture.bits[0]!;
	const colors = 1 << depth;
	const mask = colors - 1;
	const rgb = new Uint8Array(width * height * 3);
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const bit = x * depth;
			const sample = (data[y * stride + (bit >>> 3)]! >>> (8 - depth - (bit & 7))) & mask;
			const target = (y * width + x) * 3;
			if (photometric === 3) {
				for (let channel = 0; channel < 3; channel++)
					rgb[target + channel] = palette[channel * colors + sample]! >>> 8;
			} else {
				const gray = ((photometric === 0 ? mask - sample : sample) * 255) / mask;
				rgb.fill(gray, target, target + 3);
			}
		}
	}
	return { width, height, rgb };
}

function applyTiffOrientation(
	raster: DecodedRaster,
	orientation: number | undefined,
): DecodedRaster {
	if (!orientation || orientation === 1) return raster;
	const { width: w, height: h, rgb, alpha } = raster;
	const transposed = orientation >= 5;
	const outW = transposed ? h : w;
	const outH = transposed ? w : h;
	const outRgb = new Uint8Array(outW * outH * 3);
	const outAlpha = alpha ? new Uint8Array(outW * outH) : undefined;
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			let dx = x;
			let dy = y;
			switch (orientation) {
				case 2:
					dx = w - 1 - x;
					break;
				case 3:
					dx = w - 1 - x;
					dy = h - 1 - y;
					break;
				case 4:
					dy = h - 1 - y;
					break;
				case 5:
					dx = y;
					dy = x;
					break;
				case 6:
					dx = h - 1 - y;
					dy = x;
					break;
				case 7:
					dx = h - 1 - y;
					dy = w - 1 - x;
					break;
				case 8:
					dx = y;
					dy = w - 1 - x;
					break;
			}
			const src = y * w + x;
			const dst = dy * outW + dx;
			outRgb[dst * 3] = rgb[src * 3]!;
			outRgb[dst * 3 + 1] = rgb[src * 3 + 1]!;
			outRgb[dst * 3 + 2] = rgb[src * 3 + 2]!;
			if (outAlpha && alpha) outAlpha[dst] = alpha[src]!;
		}
	}
	return { width: outW, height: outH, rgb: outRgb, ...(outAlpha ? { alpha: outAlpha } : {}) };
}

/** Convert validated TIFF samples to the RGB and alpha planes the exporters use. */
export async function decodeTiffPicture(picture: TiffPicture): Promise<DecodedRaster> {
	let raster: DecodedRaster;
	if (picture.jpeg) {
		const { decodeTiffJpeg } = await import('./tiff-jpeg');
		raster = await decodeTiffJpeg(picture, picture.jpeg);
	} else {
		const data = decodeTiffStrips(picture);
		raster =
			picture.samples === 1 && picture.littleEndian === undefined && !picture.sampleFormat
				? decodeIndexedTiff(picture, data)
				: decodeTiffSamples(picture, data);
	}
	return applyTiffOrientation(raster, picture.orientation);
}

export async function tiffPictureToPng(picture: TiffPicture): Promise<Uint8Array> {
	const { width, height, rgb, alpha } = await decodeTiffPicture(picture);
	return encodePng(width, height, rgb, alpha);
}
