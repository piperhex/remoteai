import type { DecodedRaster } from './raster-decode';

function clampByte(value: number): number {
	return value <= 0 ? 0 : value >= 255 ? 255 : Math.round(value);
}

/** Convert BT.601 YCbCr (0..255) to sRGB bytes. */
export function writeYcbcrPixel(
	rgb: Uint8Array,
	offset: number,
	y: number,
	cb: number,
	cr: number,
): void {
	const dCb = cb - 128;
	const dCr = cr - 128;
	rgb[offset] = clampByte(y + 1.402 * dCr);
	rgb[offset + 1] = clampByte(y - 0.344136 * dCb - 0.714136 * dCr);
	rgb[offset + 2] = clampByte(y + 1.772 * dCb);
}

/** Decode 8-bit non-JPEG YCbCr (photometric 6), handling TIFF 6.0 Section 21 subsampling. */
export function decodeYcbcrTiff(
	width: number,
	height: number,
	data: Uint8Array,
	subsampling: readonly [number, number],
	planar: boolean,
): DecodedRaster {
	const [subX, subY] = subsampling;
	const rgb = new Uint8Array(width * height * 3);
	if (planar || (subX === 1 && subY === 1)) {
		for (let i = 0; i < width * height; i++) {
			writeYcbcrPixel(rgb, i * 3, data[i * 3]!, data[i * 3 + 1]!, data[i * 3 + 2]!);
		}
		return { width, height, rgb };
	}
	const blocksX = Math.ceil(width / subX);
	const blocksY = Math.ceil(height / subY);
	const blockSize = subX * subY + 2;
	const rowBlocks = blocksX * blockSize;
	for (let by = 0; by < blocksY; by++) {
		for (let bx = 0; bx < blocksX; bx++) {
			const base = by * rowBlocks + bx * blockSize;
			const cb = data[base + subX * subY] ?? 128;
			const cr = data[base + subX * subY + 1] ?? 128;
			for (let dy = 0; dy < subY; dy++) {
				const py = by * subY + dy;
				if (py >= height) break;
				for (let dx = 0; dx < subX; dx++) {
					const px = bx * subX + dx;
					if (px >= width) break;
					const yVal = data[base + dy * subX + dx] ?? 0;
					writeYcbcrPixel(rgb, (py * width + px) * 3, yVal, cb, cr);
				}
			}
		}
	}
	return { width, height, rgb };
}

function labFInv(t: number): number {
	const delta = 6 / 29;
	return t > delta ? t * t * t : 3 * delta * delta * (t - 4 / 29);
}

function linearToSrgbByte(linear: number): number {
	if (linear <= 0) return 0;
	if (linear >= 1) return 255;
	const s = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
	return clampByte(s * 255);
}

/** Convert CIE L*a*b* (D50 illuminant, standard for TIFF/ICC) to sRGB (D65) bytes. */
export function writeLabPixel(
	rgb: Uint8Array,
	offset: number,
	lStar: number,
	aStar: number,
	bStar: number,
): void {
	const fy = (lStar + 16) / 116;
	const fx = fy + aStar / 500;
	const fz = fy - bStar / 200;
	// D50 reference white (ICC profile connection space)
	const x50 = 0.96422 * labFInv(fx);
	const y50 = labFInv(fy);
	const z50 = 0.82521 * labFInv(fz);
	// Bradford chromatic adaptation D50 -> D65
	const x65 = 0.9555766 * x50 - 0.0230393 * y50 + 0.0631636 * z50;
	const y65 = -0.0282895 * x50 + 1.0099416 * y50 + 0.0210077 * z50;
	const z65 = 0.0122982 * x50 - 0.020483 * y50 + 1.3299098 * z50;
	// XYZ (D65) -> linear sRGB
	const r = 3.2404542 * x65 - 1.5371385 * y65 - 0.4985314 * z65;
	const g = -0.969266 * x65 + 1.8760108 * y65 + 0.041556 * z65;
	const b = 0.0556434 * x65 - 0.2040259 * y65 + 1.0572252 * z65;
	rgb[offset] = linearToSrgbByte(r);
	rgb[offset + 1] = linearToSrgbByte(g);
	rgb[offset + 2] = linearToSrgbByte(b);
}

/** Decode CIELab (photometric 8) or ICCLab (photometric 9) 8-bit or 16-bit samples. */
export function decodeLabTiff(
	width: number,
	height: number,
	data: Uint8Array,
	photometric: number,
	samples: number,
	alphaMode: number,
	littleEndian: boolean | undefined,
): DecodedRaster {
	const pixels = width * height;
	const rgb = new Uint8Array(pixels * 3);
	const hasAlpha = samples >= 4 && (alphaMode === 1 || alphaMode === 2);
	const alpha = hasAlpha ? new Uint8Array(pixels) : undefined;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const wide = littleEndian !== undefined;
	const max = wide ? 65535 : 255;
	for (let pixel = 0; pixel < pixels; pixel++) {
		const at = pixel * samples;
		let lStar: number;
		let aStar: number;
		let bStar: number;
		if (wide) {
			const rawL = view.getUint16(at * 2, littleEndian);
			lStar = photometric === 9 ? (rawL * 100) / 65280 : (rawL * 100) / 65535;
			if (photometric === 8) {
				aStar = view.getInt16((at + 1) * 2, littleEndian) / 256;
				bStar = view.getInt16((at + 2) * 2, littleEndian) / 256;
			} else {
				aStar = view.getUint16((at + 1) * 2, littleEndian) / 256 - 128;
				bStar = view.getUint16((at + 2) * 2, littleEndian) / 256 - 128;
			}
		} else {
			lStar = (data[at]! * 100) / 255;
			if (photometric === 8) {
				aStar = (data[at + 1]! << 24) >> 24;
				bStar = (data[at + 2]! << 24) >> 24;
			} else {
				aStar = data[at + 1]! - 128;
				bStar = data[at + 2]! - 128;
			}
		}
		writeLabPixel(rgb, pixel * 3, lStar, aStar, bStar);
		if (alpha) {
			const a = wide ? view.getUint16((at + 3) * 2, littleEndian) : data[at + 3]!;
			alpha[pixel] = Math.round((a * 255) / max);
		}
	}
	return { width, height, rgb, ...(alpha ? { alpha } : {}) };
}

/** Decode 32-bit IEEE float TIFF samples (SampleFormat = 3) in [0..1] range. */
export function decodeFloatTiff(
	width: number,
	height: number,
	data: Uint8Array,
	photometric: number,
	samples: number,
	alphaMode: number,
	littleEndian: boolean,
): DecodedRaster {
	const pixels = width * height;
	const rgb = new Uint8Array(pixels * 3);
	const baseChannels = photometric === 5 ? 4 : photometric === 2 ? 3 : 1;
	const hasAlpha = samples > baseChannels && (alphaMode === 1 || alphaMode === 2);
	const alpha = hasAlpha ? new Uint8Array(pixels) : undefined;
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const read = (i: number) => {
		const v = view.getFloat32(i * 4, littleEndian);
		return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : 0;
	};
	for (let pixel = 0; pixel < pixels; pixel++) {
		const at = pixel * samples;
		const a = alpha ? read(at + baseChannels) : 1;
		if (alpha) alpha[pixel] = clampByte(a * 255);
		const invA = alphaMode === 1 && a > 0 ? 1 / a : 1;
		if (photometric === 5) {
			const c = read(at);
			const m = read(at + 1);
			const y = read(at + 2);
			const k = read(at + 3);
			const invK = 1 - k;
			rgb[pixel * 3] = clampByte(255 * (1 - c) * invK * invA);
			rgb[pixel * 3 + 1] = clampByte(255 * (1 - m) * invK * invA);
			rgb[pixel * 3 + 2] = clampByte(255 * (1 - y) * invK * invA);
		} else {
			for (let ch = 0; ch < 3; ch++) {
				const raw = read(at + (baseChannels === 1 ? 0 : ch));
				const val = photometric === 0 ? 1 - raw : raw;
				rgb[pixel * 3 + ch] = clampByte(val * 255 * invA);
			}
		}
	}
	return { width, height, rgb, ...(alpha ? { alpha } : {}) };
}
