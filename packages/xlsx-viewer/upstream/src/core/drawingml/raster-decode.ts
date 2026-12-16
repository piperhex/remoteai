import { unzlibSync } from 'fflate';
import { inspectRasterImage, type RasterImageInfo, type RasterImageOptions } from './raster-image';

/** Decoded 8-bit pixels: RGB samples, plus an alpha plane when a pixel is not opaque. */
export interface DecodedRaster {
	width: number;
	height: number;
	rgb: Uint8Array;
	alpha?: Uint8Array;
}

const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// Adam7 passes, as (first column, first row, column step, row step).
const ADAM7 = [
	[0, 0, 8, 8],
	[4, 0, 8, 8],
	[0, 4, 4, 8],
	[2, 0, 4, 4],
	[0, 2, 2, 4],
	[1, 0, 2, 2],
	[0, 1, 1, 2],
] as const;
const ADAM7_PASS = ADAM7.reduce((mask, [x, y, dx, dy], pass) => {
	for (let row: number = y; row < 8; row += dy)
		for (let col: number = x; col < 8; col += dx) mask[row * 8 + col] = pass;
	return mask;
}, new Uint8Array(64));
const PROGRESSIVE = [[0, 0, 1, 1]] as const;

export function pngChunks(bytes: Uint8Array): { type: string; data: Uint8Array }[] {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const out: { type: string; data: Uint8Array }[] = [];
	for (let at = 8; at + 12 <= bytes.length;) {
		const length = view.getUint32(at);
		const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
		if (at + 12 + length > bytes.length) break;
		out.push({ type, data: bytes.subarray(at + 8, at + 8 + length) });
		if (type === 'IEND') break;
		at += 12 + length;
	}
	return out;
}

export function pngImageData(parts: ReturnType<typeof pngChunks>): Uint8Array {
	const idat = parts.filter((part) => part.type === 'IDAT');
	if (idat.length === 1) return idat[0]!.data;
	const joined = new Uint8Array(idat.reduce((sum, part) => sum + part.data.length, 0));
	let offset = 0;
	for (const part of idat) {
		joined.set(part.data, offset);
		offset += part.data.length;
	}
	return joined;
}

function paeth(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Reverses the PNG row filters in place, leaving the filter byte before each row. */
function unfilter(data: Uint8Array, stride: number, height: number, bpp: number): boolean {
	const pitch = stride + 1;
	for (let y = 0; y < height; y++) {
		const filter = data[y * pitch]!;
		if (filter > 4) return false;
		if (!filter) continue;
		const at = y * pitch + 1;
		for (let x = 0; x < stride; x++) {
			const left = x >= bpp ? data[at + x - bpp]! : 0;
			const up = y ? data[at - pitch + x]! : 0;
			const corner = y && x >= bpp ? data[at - pitch + x - bpp]! : 0;
			const value = data[at + x]!;
			data[at + x] =
				(filter === 1
					? value + left
					: filter === 2
						? value + up
						: filter === 3
							? value + ((left + up) >> 1)
							: filter === 4
								? value + paeth(left, up, corner)
								: value) & 0xff;
		}
	}
	return true;
}

/**
 * Decodes a PNG (including Adam7, with 16-bit samples reduced to 8) into RGB and alpha planes.
 * Returns `undefined` for malformed images. The size limits of `inspectRasterImage` apply,
 * and the inflated data is bounded by the declared size.
 */
export function decodePng(
	bytes: Uint8Array,
	limits: RasterImageOptions = {},
): DecodedRaster | undefined {
	let info;
	try {
		info = inspectRasterImage(bytes, limits);
	} catch {
		return undefined;
	}
	return decodeInspectedPng(bytes, info);
}

/** Decode a PNG that has passed structural validation, optionally reducing its output size. */
export function decodeInspectedPng(
	bytes: Uint8Array,
	info: RasterImageInfo,
	maxOutputPixels = Infinity,
): DecodedRaster | undefined {
	if (info.mimeType !== 'image/png') return undefined;
	const parts = pngChunks(bytes);
	const header = parts.find((part) => part.type === 'IHDR')?.data;
	if (!header || header.length < 13) return undefined;
	const { pixelWidth: sourceWidth, pixelHeight: sourceHeight } = info;
	const depth = header[8]!;
	const colorType = header[9]!;
	const channels = PNG_CHANNELS[colorType];
	if (!channels || (header[12] !== 0 && header[12] !== 1) || ![1, 2, 4, 8, 16].includes(depth))
		return undefined;
	const interlaced = header[12] === 1;
	let inflatedBytes = 0;
	const passes = (interlaced ? ADAM7 : PROGRESSIVE).map(([x, y, dx, dy]) => {
		const columns = Math.ceil((sourceWidth - x) / dx);
		const height = Math.ceil((sourceHeight - y) / dy);
		const stride = Math.ceil((Math.max(0, columns) * channels * depth) / 8);
		const size = stride > 0 && height > 0 ? (stride + 1) * height : 0;
		const offset = inflatedBytes;
		inflatedBytes += size;
		return { x, y, dx, dy, stride, height, size, offset };
	});
	if (inflatedBytes > 128 * 1024 * 1024) return undefined;
	const joined = pngImageData(parts);
	let raw: Uint8Array;
	try {
		raw = unzlibSync(joined, { out: new Uint8Array(inflatedBytes + 1) });
	} catch {
		return undefined;
	}
	if (raw.length !== inflatedBytes) return undefined;
	const bpp = Math.ceil((channels * depth) / 8);
	for (const { stride, height, size, offset } of passes) {
		if (size && !unfilter(raw.subarray(offset, offset + size), stride, height, bpp))
			return undefined;
	}
	const sample = (at: number, index: number): number => {
		if (depth === 8) return raw[at + index]!;
		if (depth === 16) return (raw[at + index * 2]! << 8) | raw[at + index * 2 + 1]!;
		const bit = index * depth;
		return (raw[at + (bit >> 3)]! >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
	};
	const byte = (value: number): number =>
		depth === 8
			? value
			: depth === 16
				? value >> 8
				: Math.round((value * 255) / ((1 << depth) - 1));
	const palette = parts.find((part) => part.type === 'PLTE')?.data;
	const transparency = parts.find((part) => part.type === 'tRNS')?.data;
	const key =
		transparency && (colorType === 0 || colorType === 2) && transparency.length === channels * 2
			? new DataView(transparency.buffer, transparency.byteOffset, transparency.byteLength)
			: undefined;
	const transparentRed = key?.getUint16(0);
	const transparentGreen = channels === 3 ? key?.getUint16(2) : undefined;
	const transparentBlue = channels === 3 ? key?.getUint16(4) : undefined;
	const scale = Math.min(1, Math.sqrt(maxOutputPixels / (sourceWidth * sourceHeight)));
	const width = Math.max(1, Math.floor(sourceWidth * scale));
	const height = Math.max(1, Math.floor(sourceHeight * scale));
	const rgb = new Uint8Array(width * height * 3);
	const alpha = new Uint8Array(width * height).fill(255);
	let translucent = false;
	for (let y = 0; y < height; y++) {
		const sy = Math.floor(((y + 0.5) * sourceHeight) / height);
		for (let x = 0; x < width; x++) {
			const sx = Math.floor(((x + 0.5) * sourceWidth) / width);
			const pass = passes[interlaced ? ADAM7_PASS[(sy % 8) * 8 + (sx % 8)]! : 0]!;
			const at = pass.offset + ((sy - pass.y) / pass.dy) * (pass.stride + 1) + 1;
			const sampleIndex = ((sx - pass.x) / pass.dx) * channels;
			const pixel = y * width + x;
			let r: number;
			let g: number;
			let b: number;
			let a = 255;
			if (colorType === 3) {
				const index = sample(at, sampleIndex);
				if (!palette || index * 3 + 2 >= palette.length) return undefined;
				[r, g, b] = [palette[index * 3]!, palette[index * 3 + 1]!, palette[index * 3 + 2]!];
				if (transparency && index < transparency.length) a = transparency[index]!;
			} else if (colorType === 0 || colorType === 4) {
				const gray = sample(at, sampleIndex);
				r = g = b = byte(gray);
				if (colorType === 4) a = byte(sample(at, sampleIndex + 1));
				else if (gray === transparentRed) a = 0;
			} else {
				const red = sample(at, sampleIndex);
				const green = sample(at, sampleIndex + 1);
				const blue = sample(at, sampleIndex + 2);
				r = byte(red);
				g = byte(green);
				b = byte(blue);
				if (colorType === 6) a = byte(sample(at, sampleIndex + 3));
				else if (red === transparentRed && green === transparentGreen && blue === transparentBlue)
					a = 0;
			}
			rgb[pixel * 3] = r;
			rgb[pixel * 3 + 1] = g;
			rgb[pixel * 3 + 2] = b;
			alpha[pixel] = a;
			if (a !== 255) translucent = true;
		}
	}
	return translucent ? { width, height, rgb, alpha } : { width, height, rgb };
}
