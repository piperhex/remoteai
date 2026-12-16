import { unzlibSync } from 'fflate';
import { adler32 } from '../digest/adler32';
import { pngChunks, pngImageData } from './raster-decode';
import type { RasterImageInfo } from './raster-image';

/**
 * A checked PNG datastream that can be copied into PDF as Predictor 15 samples (8-bit or 16-bit
 * grayscale/RGB, or 1/2/4/8-bit indexed palette without transparency).
 * Inflates once into a bounded buffer to verify the byte count, Adler-32, and row filters.
 */
export function opaquePngStream(
	bytes: Uint8Array,
	info: RasterImageInfo,
):
	| {
			data: Uint8Array;
			channels: 1 | 3;
			bitsPerComponent: 1 | 2 | 4 | 8 | 16;
			palette?: Uint8Array;
	  }
	| undefined {
	if (info.mimeType !== 'image/png' || bytes[28] !== 0) return undefined;
	const bitDepth = bytes[24];
	const colorType = bytes[25];
	let channels: 1 | 3 | undefined;
	let bpc: 1 | 2 | 4 | 8 | 16 | undefined;
	if ((colorType === 0 || colorType === 2) && (bitDepth === 8 || bitDepth === 16)) {
		channels = colorType === 0 ? 1 : 3;
		bpc = bitDepth;
	} else if (
		colorType === 3 &&
		(bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8)
	) {
		channels = 1;
		bpc = bitDepth;
	}
	if (!channels || !bpc) return undefined;
	const pitch = Math.ceil((info.pixelWidth * channels * bpc) / 8) + 1;
	const size = pitch * info.pixelHeight;
	// Small icons have little to gain from the extra validation pass.
	if (size < 64 * 1024 || size > 128 * 1024 * 1024) return undefined;
	const parts = pngChunks(bytes);
	if (parts.some(({ type }) => type === 'tRNS')) return undefined;
	let palette: Uint8Array | undefined;
	if (colorType === 3) {
		const plte = parts.find(({ type }) => type === 'PLTE');
		if (!plte || plte.data.length === 0 || plte.data.length % 3 !== 0 || plte.data.length > 768)
			return undefined;
		palette = plte.data;
	}
	const data = pngImageData(parts);
	if (data.length < 6) return undefined;
	try {
		const raw = unzlibSync(data, { out: new Uint8Array(size + 1) });
		const checksum = new DataView(data.buffer, data.byteOffset + data.length - 4, 4).getUint32(0);
		if (raw.length !== size || adler32(raw) !== checksum) return undefined;
		for (let offset = 0; offset < size; offset += pitch) if (raw[offset]! > 4) return undefined;
		return {
			data,
			channels,
			bitsPerComponent: bpc,
			...(palette ? { palette } : {}),
		};
	} catch {
		return undefined;
	}
}
