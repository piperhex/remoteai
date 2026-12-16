import type { DecodedRaster } from './raster-decode';
import { decodeInspectedJpeg } from './jpeg-raster';
import { inspectRasterImageStructure, RasterImageError, type ImageLimits } from './raster-image';
import type { TiffPicture } from './tiff-picture';

export interface TiffOjpegTables {
	qTables: Uint8Array[];
	dcTables: Uint8Array[];
	acTables: Uint8Array[];
	restartInterval: number;
	subsampling: readonly [number, number];
}

export interface TiffJpeg {
	tables: Uint8Array | undefined;
	ojpeg?: TiffOjpegTables;
	blockWidth: number;
	blockHeight: number;
	across: number;
	limits: ImageLimits;
}

function invalidJpeg(): never {
	throw new RasterImageError('invalid-image', 'Invalid TIFF JPEG block.');
}

/** Synthesize a standard baseline JPEG interchange stream from TIFF 6.0 OJPEG tags and strips. */
function buildOjpegStream(picture: TiffPicture, ojpeg: TiffOjpegTables): Uint8Array {
	const { pixelWidth: width, pixelHeight: height, samples } = picture;
	const { qTables, dcTables, acTables, restartInterval, subsampling } = ojpeg;
	if (
		width > 0xffff ||
		height > 0xffff ||
		qTables.length !== samples ||
		dcTables.length !== samples ||
		acTables.length !== samples
	)
		return invalidJpeg();
	const parts: Uint8Array[] = [new Uint8Array([0xff, 0xd8])];
	for (let i = 0; i < samples; i++) {
		const qt = qTables[i]!;
		const seg = new Uint8Array(5 + qt.length);
		seg[0] = 0xff;
		seg[1] = 0xdb;
		seg[2] = 0;
		seg[3] = 3 + qt.length;
		seg[4] = i;
		seg.set(qt, 5);
		parts.push(seg);
	}
	const sofLen = 8 + 3 * samples;
	const sof = new Uint8Array(2 + sofLen);
	sof[0] = 0xff;
	sof[1] = 0xc0;
	sof[2] = sofLen >>> 8;
	sof[3] = sofLen & 0xff;
	sof[4] = 8;
	sof[5] = height >>> 8;
	sof[6] = height & 0xff;
	sof[7] = width >>> 8;
	sof[8] = width & 0xff;
	sof[9] = samples;
	for (let c = 0; c < samples; c++) {
		sof[10 + c * 3] = c + 1;
		sof[11 + c * 3] = c === 0 && samples === 3 ? (subsampling[0] << 4) | subsampling[1] : 0x11;
		sof[12 + c * 3] = c;
	}
	parts.push(sof);
	const pushDht = (cls: number, id: number, data: Uint8Array) => {
		const len = 3 + data.length;
		const seg = new Uint8Array(2 + len);
		seg[0] = 0xff;
		seg[1] = 0xc4;
		seg[2] = len >>> 8;
		seg[3] = len & 0xff;
		seg[4] = (cls << 4) | id;
		seg.set(data, 5);
		parts.push(seg);
	};
	for (let i = 0; i < samples; i++) pushDht(0, i, dcTables[i]!);
	for (let i = 0; i < samples; i++) pushDht(1, i, acTables[i]!);
	if (restartInterval > 0) {
		parts.push(
			new Uint8Array([0xff, 0xdd, 0x00, 0x04, restartInterval >>> 8, restartInterval & 0xff]),
		);
	}
	const sosLen = 6 + 2 * samples;
	const sos = new Uint8Array(2 + sosLen);
	sos[0] = 0xff;
	sos[1] = 0xda;
	sos[2] = sosLen >>> 8;
	sos[3] = sosLen & 0xff;
	sos[4] = samples;
	for (let c = 0; c < samples; c++) {
		sos[5 + c * 2] = c + 1;
		sos[6 + c * 2] = (c << 4) | c;
	}
	sos[5 + samples * 2] = 0;
	sos[6 + samples * 2] = 63;
	sos[7 + samples * 2] = 0;
	parts.push(sos);
	for (let i = 0; i < picture.strips.length; i++) {
		let strip = picture.strips[i]!.encoded;
		if (strip.length >= 2 && strip[strip.length - 2] === 0xff && strip[strip.length - 1] === 0xd9) {
			strip = strip.subarray(0, strip.length - 2);
		}
		if (
			i > 0 &&
			restartInterval > 0 &&
			!(strip.length >= 2 && strip[0] === 0xff && strip[1]! >= 0xd0 && strip[1]! <= 0xd7)
		) {
			parts.push(new Uint8Array([0xff, 0xd0 + ((i - 1) & 7)]));
		}
		parts.push(strip);
	}
	parts.push(new Uint8Array([0xff, 0xd9]));
	let total = 0;
	for (const part of parts) total += part.length;
	const out = new Uint8Array(total);
	let at = 0;
	for (const part of parts) {
		out.set(part, at);
		at += part.length;
	}
	return out;
}

/** TIFF 6.0 JPEG segments can share a tables-only JPEG stream. */
function withTables(tables: Uint8Array | undefined, segment: Uint8Array): Uint8Array {
	if (segment[0] !== 0xff || segment[1] !== 0xd8) return invalidJpeg();
	if (!tables) return segment;
	if (
		tables[0] !== 0xff ||
		tables[1] !== 0xd8 ||
		tables[tables.length - 2] !== 0xff ||
		tables[tables.length - 1] !== 0xd9
	)
		return invalidJpeg();
	const tableEnd = tables.length - 2;
	const jpeg = new Uint8Array(tableEnd + segment.length - 2);
	jpeg.set(tables.subarray(0, tableEnd));
	jpeg.set(segment.subarray(2), tableEnd);
	return jpeg;
}

export async function decodeTiffJpeg(picture: TiffPicture, jpeg: TiffJpeg): Promise<DecodedRaster> {
	if (jpeg.ojpeg) {
		const stream = buildOjpegStream(picture, jpeg.ojpeg);
		const info = inspectRasterImageStructure(stream, jpeg.limits);
		if (
			info.mimeType !== 'image/jpeg' ||
			info.pixelWidth !== picture.pixelWidth ||
			info.pixelHeight !== picture.pixelHeight
		)
			return invalidJpeg();
		return decodeInspectedJpeg(stream, info, picture.photometric === 6);
	}
	const { pixelWidth: width, pixelHeight: height } = picture;
	const rgb = new Uint8Array(width * height * 3);
	for (const [index, { encoded }] of picture.strips.entries()) {
		const left = (index % jpeg.across) * jpeg.blockWidth;
		const top = Math.floor(index / jpeg.across) * jpeg.blockHeight;
		const columns = Math.min(jpeg.blockWidth, width - left);
		const rows = Math.min(jpeg.blockHeight, height - top);
		const stream = withTables(jpeg.tables, encoded);
		const info = inspectRasterImageStructure(stream, jpeg.limits);
		if (
			info.mimeType !== 'image/jpeg' ||
			info.pixelWidth !== jpeg.blockWidth ||
			info.pixelHeight < rows ||
			info.pixelHeight > jpeg.blockHeight
		)
			return invalidJpeg();
		const pixels = await decodeInspectedJpeg(stream, info, picture.photometric === 6);
		const stride = pixels.width * 3;
		for (let y = 0; y < rows; y++)
			rgb.set(
				pixels.rgb.subarray(y * stride, y * stride + columns * 3),
				((top + y) * width + left) * 3,
			);
	}
	return { width, height, rgb };
}
