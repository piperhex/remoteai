import type { DecodedRaster } from './raster-decode';
import { RasterImageError, type RasterImageInfo } from './raster-image';

/** Decode a bounded, inspected JPEG into interleaved RGB samples. */
export async function decodeInspectedJpeg(
	bytes: Uint8Array,
	info: Pick<RasterImageInfo, 'pixelWidth' | 'pixelHeight'>,
	colorTransform?: boolean,
): Promise<DecodedRaster> {
	const imported = await import('jpeg-js');
	const decoder = ('default' in imported ? imported.default : imported) as typeof import('jpeg-js');
	const { pixelWidth: width, pixelHeight: height } = info;
	const image = decoder.decode(bytes, {
		useTArray: true,
		formatAsRGBA: false,
		...(colorTransform !== undefined && { colorTransform }),
		tolerantDecoding: false,
		maxResolutionInMP: Math.ceil((width * height) / 1_000_000),
		maxMemoryUsageInMB: 256,
	});
	if (image.width !== width || image.height !== height || image.data.length !== width * height * 3)
		throw new RasterImageError('invalid-image', 'JPEG dimensions do not match its frame header.');
	return { width, height, rgb: image.data };
}
