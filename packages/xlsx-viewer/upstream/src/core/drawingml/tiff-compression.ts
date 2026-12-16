import { unzlibSync } from 'fflate';
import { adler32 } from '../digest/adler32';
import { decodeCcittBits, type CcittOptions } from '../pdf/ccitt';
import { RasterImageError } from './raster-image';

function invalidStrip(): never {
	throw new RasterImageError('invalid-image', 'Invalid or truncated TIFF strip.');
}

export interface TiffFaxOptions extends Omit<CcittOptions, 'rows'> {
	reverseBits: boolean;
}

export function undoTiffPredictor(
	data: Uint8Array,
	pitch: number,
	samples: number,
	littleEndian: boolean | undefined,
): void {
	if (littleEndian === undefined) {
		for (let row = 0; row < data.length; row += pitch)
			for (let i = row + samples; i < row + pitch; i++) data[i] = data[i]! + data[i - samples]!;
		return;
	}
	const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
	const distance = samples * 2;
	for (let row = 0; row < data.length; row += pitch)
		for (let i = row + distance; i < row + pitch; i += 2)
			view.setUint16(
				i,
				view.getUint16(i, littleEndian) + view.getUint16(i - distance, littleEndian),
				littleEndian,
			);
}

/** Undo Adobe TIFF Technical Note 3 floating-point horizontal differencing (Predictor = 3). */
export function undoTiffFloatPredictor(
	data: Uint8Array,
	pitch: number,
	samples: number,
	littleEndian: boolean,
): void {
	const rowTmp = new Uint8Array(pitch);
	const sampleCount = pitch >>> 2;
	for (let row = 0; row < data.length; row += pitch) {
		for (let i = samples; i < pitch; i++) {
			data[row + i] = (data[row + i]! + data[row + i - samples]!) & 0xff;
		}
		rowTmp.set(data.subarray(row, row + pitch));
		for (let s = 0; s < sampleCount; s++) {
			const dst = row + s * 4;
			if (littleEndian) {
				data[dst] = rowTmp[3 * sampleCount + s]!;
				data[dst + 1] = rowTmp[2 * sampleCount + s]!;
				data[dst + 2] = rowTmp[sampleCount + s]!;
				data[dst + 3] = rowTmp[s]!;
			} else {
				data[dst] = rowTmp[s]!;
				data[dst + 1] = rowTmp[sampleCount + s]!;
				data[dst + 2] = rowTmp[2 * sampleCount + s]!;
				data[dst + 3] = rowTmp[3 * sampleCount + s]!;
			}
		}
	}
}

/** Reverse bit order within every byte (TIFF FillOrder = 2). */
export function reverseTiffBits(data: Uint8Array): void {
	for (let i = 0; i < data.length; i++) {
		let byte = data[i]!;
		byte = ((byte & 0x55) << 1) | ((byte >>> 1) & 0x55);
		byte = ((byte & 0x33) << 2) | ((byte >>> 2) & 0x33);
		data[i] = ((byte << 4) | (byte >>> 4)) & 0xff;
	}
}

function inflateStrip(encoded: Uint8Array, size: number): Uint8Array {
	if (encoded.length >= 6) {
		const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
		try {
			const decoded = unzlibSync(encoded, { out: new Uint8Array(size + 1) });
			if (decoded.length === size && adler32(decoded) === view.getUint32(encoded.length - 4))
				return decoded;
		} catch {
			// Report invalid compressed strips consistently with the other codecs.
		}
	}
	throw new RasterImageError('invalid-image', 'Invalid TIFF Deflate strip.');
}

function faxStrip(encoded: Uint8Array, size: number, fax: TiffFaxOptions): Uint8Array {
	const data = fax.reverseBits
		? encoded.map((byte) => {
				byte = ((byte & 0x55) << 1) | ((byte >>> 1) & 0x55);
				byte = ((byte & 0x33) << 2) | ((byte >>> 2) & 0x33);
				return (byte << 4) | (byte >>> 4);
			})
		: encoded;
	const rows = size / Math.ceil(fax.columns / 8);
	const decoded = decodeCcittBits(data, { ...fax, rows }, size);
	if (decoded.rowsDecoded !== rows || decoded.bits > data.length * 8)
		throw new RasterImageError('invalid-image', 'Invalid TIFF fax strip.');
	return decoded.bytes;
}

/** Validate a segment and, if an output buffer is provided, write its samples. */
export function readTiffSegment(
	encoded: Uint8Array,
	size: number,
	compression: number,
	fax: TiffFaxOptions | undefined,
	output?: Uint8Array,
): void {
	if (compression === 5) return tiffLzw(encoded, size, output);
	if (compression === 32773) return tiffPackBits(encoded, size, output);
	if (compression === 8 || compression === 32946) {
		const decoded = inflateStrip(encoded, size);
		output?.set(decoded);
	} else if (fax) {
		const decoded = faxStrip(encoded, size, fax);
		output?.set(decoded);
	} else {
		if (encoded.length !== size) invalidStrip();
		output?.set(encoded);
	}
}

/** TIFF 6.0 LZW, MSB first with early code-width changes. A validation pass needs only lengths. */
export function tiffLzw(source: Uint8Array, size: number, output?: Uint8Array): void {
	const lengths = new Uint16Array(4096);
	lengths.fill(1, 0, 256);
	const starts = output && new Uint32Array(4096);
	let bit = 0;
	let written = 0;
	let width = 9;
	let next = 258;
	let previous = -1;
	if (source[0] !== 128 || (source[1] ?? 255) >= 128) invalidStrip();
	while (bit + width <= source.length * 8) {
		const at = bit >>> 3;
		const word = (source[at]! << 16) | ((source[at + 1] ?? 0) << 8) | (source[at + 2] ?? 0);
		const code = (word >>> (24 - (bit & 7) - width)) & ((1 << width) - 1);
		bit += width;
		if (code === 256) {
			width = 9;
			next = 258;
			previous = -1;
			continue;
		}
		if (code === 257) {
			if (written !== size) invalidStrip();
			return;
		}
		if (code > next || (code === next && (previous === -1 || next === 4096))) invalidStrip();
		const special = code === next;
		const length = special ? lengths[previous]! + 1 : lengths[code]!;
		if (written + length > size) invalidStrip();
		if (output && starts) {
			const from = special ? previous : code;
			if (from < 256) output[written] = from;
			else output.copyWithin(written, starts[from]!, starts[from]! + lengths[from]!);
			if (special) output[written + length - 1] = output[written]!;
			if (previous !== -1 && next < 4096) starts[next] = written - lengths[previous]!;
		}
		if (previous !== -1 && next < 4096) {
			lengths[next++] = lengths[previous]! + 1;
			if (width < 12 && next === (1 << width) - 1) width++;
		}
		written += length;
		previous = code;
	}
	invalidStrip();
}

/** Each PackBits run must fit inside the strip's encoded and decoded ranges. */
export function tiffPackBits(source: Uint8Array, size: number, output?: Uint8Array): void {
	let written = 0;
	for (let at = 0; at < source.length;) {
		const header = source[at++]!;
		if (header === 128) continue;
		const literal = header < 128;
		const count = literal ? header + 1 : 257 - header;
		const end = at + (literal ? count : 1);
		if (end > source.length || written + count > size) invalidStrip();
		if (output) {
			if (literal) output.set(source.subarray(at, end), written);
			else output.fill(source[at]!, written, written + count);
		}
		at = end;
		written += count;
	}
	if (written !== size) invalidStrip();
}
