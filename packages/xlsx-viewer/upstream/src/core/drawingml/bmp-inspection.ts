import type { DecodedRaster } from './raster-decode';
import { checkImageDimensions, RasterImageError, type ImageLimits } from './raster-image';
import { decodeBmpRle } from './bmp-rle';

/** A BI_JPEG or BI_PNG payload stored inside a Windows BMP file. */
export function bmpEncodedImage(bytes: Uint8Array):
	| {
			bytes: Uint8Array;
			width: number;
			height: number;
	  }
	| undefined {
	if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const compression = view.getUint32(30, true);
	if (compression !== 4 && compression !== 5) return undefined;
	const header = view.getUint32(14, true);
	const start = view.getUint32(10, true);
	const size = view.getUint32(34, true);
	const width = view.getInt32(18, true);
	const height = view.getInt32(22, true);
	if (
		header < 40 ||
		start < 14 + header ||
		!size ||
		size > bytes.length - start ||
		width <= 0 ||
		height <= 0 ||
		view.getUint16(26, true) !== 1
	)
		return undefined;
	const encoded = bytes.subarray(start, start + size);
	if (
		compression === 4
			? encoded[0] !== 0xff || encoded[1] !== 0xd8
			: encoded[0] !== 0x89 || encoded[1] !== 0x50 || encoded[2] !== 0x4e || encoded[3] !== 0x47
	)
		return undefined;
	return { bytes: encoded, width, height };
}

/** Inspect a Windows BMP file before passing it to a browser image decoder. */
export function inspectBmp(view: DataView, limits: ImageLimits): [number, number] {
	const { width, height } = readBmp(view, limits, true);
	return [width, height];
}

function readBmp(view: DataView, limits: ImageLimits, strict: boolean) {
	const invalid = () => new RasterImageError('invalid-image', 'Invalid or truncated BMP file.');
	if (view.byteLength < 26 || (strict && view.getUint32(2, true) !== view.byteLength))
		throw invalid();
	const pixels = view.getUint32(10, true);
	const header = view.getUint32(14, true);
	if (header + 14 > view.byteLength || pixels < header + 14) throw invalid();
	if (![12, 40, 52, 56, 108, 124].includes(header))
		throw new RasterImageError('unsupported-image', 'Unsupported BMP header.');
	const core = header === 12;
	const width = core ? view.getUint16(18, true) : view.getInt32(18, true);
	const signedHeight = core ? view.getUint16(20, true) : view.getInt32(22, true);
	const height = Math.abs(signedHeight);
	const depth = view.getUint16(core ? 24 : 28, true);
	const compression = core ? 0 : view.getUint32(30, true);
	const bitfields =
		!core &&
		(depth === 16 || depth === 32) &&
		(compression === 3 || (!strict && compression === 6 && header !== 52));
	const rle =
		!strict &&
		signedHeight > 0 &&
		((compression === 1 && depth === 8) || (compression === 2 && depth === 4));
	if (width <= 0 || view.getUint16(core ? 22 : 26, true) !== 1) throw invalid();
	checkImageDimensions(width, height, limits);
	if (
		!(strict ? [1, 4, 8, 16, 24, 32] : [1, 2, 4, 8, 16, 24, 32]).includes(depth) ||
		(compression !== 0 && !rle && !bitfields)
	)
		throw new RasterImageError('unsupported-image', 'Unsupported BMP pixel format or compression.');
	const colors = depth <= 8 ? (core ? 0 : view.getUint32(46, true)) || 2 ** depth : 0;
	const maskBytes = bitfields && header === 40 ? (compression === 6 ? 16 : 12) : 0;
	const palette = 14 + header + maskBytes;
	const paletteEntrySize = core ? 3 : 4;
	const stride = Math.ceil((width * depth) / 32) * 4;
	const encodedSize = rle ? view.getUint32(34, true) || view.byteLength - pixels : stride * height;
	if (
		colors > 2 ** depth ||
		pixels < palette + colors * paletteEntrySize ||
		encodedSize > view.byteLength - pixels
	)
		throw invalid();
	if (strict && header === 124 && (view.getUint32(126, true) || view.getUint32(130, true)))
		throw new RasterImageError('unsupported-image', 'BMP color profiles are unsupported.');
	const bitfieldAlpha =
		compression === 6 ||
		(!strict && compression === 3 && header >= 56 && view.getUint32(66, true) !== 0);
	return {
		width,
		height,
		depth,
		compression,
		pixels,
		stride,
		topDown: signedHeight < 0,
		palette,
		paletteEntrySize,
		colors,
		rle,
		encodedSize,
		hasAlpha: bitfieldAlpha,
	};
}

function bmpChannels(view: DataView, depth: number, compression: number, hasAlpha: boolean) {
	const masks =
		compression === 3 || compression === 6
			? [view.getUint32(54, true), view.getUint32(58, true), view.getUint32(62, true)]
			: [0x7c00, 0x03e0, 0x001f];
	if (hasAlpha) masks.push(view.getUint32(66, true));
	let used = 0;
	return masks.map((mask) => {
		const shift = 31 - Math.clz32(mask & -mask);
		const max = mask >>> shift;
		if (!mask || mask >= 2 ** depth || used & mask || max & (max + 1))
			throw new RasterImageError('invalid-image', 'Invalid BMP color masks.');
		used |= mask;
		return (value: number) => Math.round((((value & mask) >>> shift) * 255) / max);
	});
}

/** Decode uncompressed or RGB bitfield BMP pixels, including indexed Windows and OS/2 BMPs. */
export function decodeBmp(bytes: Uint8Array, limits: ImageLimits): DecodedRaster | undefined {
	if (bytes[0] !== 0x42 || bytes[1] !== 0x4d || bytes.length > limits.maxImageBytes)
		return undefined;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	try {
		const bmp = readBmp(view, limits, false);
		const { width, height, depth, compression, pixels, stride } = bmp;
		if (bmp.rle) {
			const rgb = decodeBmpRle(
				bytes.subarray(pixels, pixels + bmp.encodedSize),
				bytes.subarray(bmp.palette, bmp.palette + bmp.colors * 4),
				width,
				height,
				depth,
			);
			return rgb && { width, height, rgb };
		}
		const channels =
			depth === 16 || compression === 3 || bmp.hasAlpha
				? bmpChannels(view, depth, compression, bmp.hasAlpha)
				: undefined;
		const rgb = new Uint8Array(width * height * 3);
		const alpha = bmp.hasAlpha ? new Uint8Array(width * height) : undefined;
		let target = 0;
		for (let y = 0; y < height; y++) {
			const row = pixels + (bmp.topDown ? y : height - 1 - y) * stride;
			for (let x = 0; x < width; x++) {
				const bit = x * depth;
				const at = row + (bit >>> 3);
				if (channels) {
					const value = depth === 16 ? view.getUint16(at, true) : view.getUint32(at, true);
					if (alpha) alpha[target / 3] = channels[3]!(value);
					for (let channel = 0; channel < 3; channel++) rgb[target++] = channels[channel]!(value);
				} else {
					let source = at;
					if (depth <= 8) {
						const index = (bytes[at]! >>> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
						if (index >= bmp.colors) return undefined;
						source = bmp.palette + index * bmp.paletteEntrySize;
					}
					rgb[target++] = bytes[source + 2]!;
					rgb[target++] = bytes[source + 1]!;
					rgb[target++] = bytes[source]!;
				}
			}
		}
		return { width, height, rgb, ...(alpha ? { alpha } : {}) };
	} catch (error) {
		if (!(error instanceof RasterImageError)) throw error;
		return undefined;
	}
}
