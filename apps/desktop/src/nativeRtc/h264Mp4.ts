import { h264Dimensions, nalUnits } from './h264';

const TIMESCALE = 1_000_000;
const DEFAULT_FRAME_DURATION = 33_333;
const text = (value: string) => new TextEncoder().encode(value);
const zero = (size: number) => new Uint8Array(size);
const u16 = (value: number) => Uint8Array.of(value >>> 8, value & 255);
const u32 = (value: number) => Uint8Array.of(value >>> 24, value >>> 16 & 255, value >>> 8 & 255, value & 255);
export function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}
function box(type: string, ...parts: Uint8Array[]) {
  const data = concat(...parts); return concat(u32(data.length + 8), text(type), data);
}
const full = (type: string, flags: number, ...parts: Uint8Array[]) => box(type, u32(flags), ...parts);
const matrix = () => concat(u32(65536), zero(12), u32(65536), zero(12), u32(0x40000000));

function videoSample(sps: Uint8Array, pps: Uint8Array) {
  const { width, height } = h264Dimensions(sps);
  const config = box('avcC', Uint8Array.of(1, sps[1], sps[2], sps[3], 255, 225),
    u16(sps.length), sps, Uint8Array.of(1), u16(pps.length), pps);
  return box('avc1', zero(6), u16(1), zero(16), u16(width), u16(height),
    u32(0x00480000), u32(0x00480000), zero(4), u16(1), zero(32), u16(24), u16(65535), config);
}

export function initialization(sps: Uint8Array, pps: Uint8Array) {
  const { width, height } = h264Dimensions(sps);
  const mvhd = full('mvhd', 0, zero(8), u32(TIMESCALE), zero(4), u32(65536), u16(256), zero(10),
    matrix(), zero(24), u32(2));
  const tkhd = full('tkhd', 7, zero(8), u32(1), zero(8), zero(8), zero(8), matrix(),
    u32(width * 65536), u32(height * 65536));
  const mdhd = full('mdhd', 0, zero(8), u32(TIMESCALE), zero(4), u16(0x55c4), zero(2));
  const hdlr = full('hdlr', 0, zero(4), text('vide'), zero(12), text('Video\0'));
  const dref = full('dref', 0, u32(1), full('url ', 1));
  const stbl = box('stbl', full('stsd', 0, u32(1), videoSample(sps, pps)),
    full('stts', 0, u32(0)), full('stsc', 0, u32(0)), full('stsz', 0, u32(0), u32(0)), full('stco', 0, u32(0)));
  const minf = box('minf', full('vmhd', 1, zero(8)), box('dinf', dref), stbl);
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, minf));
  const mvex = box('mvex', full('trex', 0, u32(1), u32(1), u32(DEFAULT_FRAME_DURATION), u32(0), u32(0)));
  return concat(box('ftyp', text('isom'), u32(512), text('isomiso6avc1mp41')), box('moov', mvhd, trak, mvex));
}

/** Single-sample fragments keep decoding latency bounded and use the client's presentation timestamps. */
export function fragment(options: { bytes: Uint8Array; timestamp: number; sequence: number; keyframe: boolean }) {
  const nals = nalUnits(options.bytes).filter(nal => ![7, 8, 9].includes(nal[0] & 31));
  if (!nals.length) throw new Error('INVALID_RECORD');
  const sample = concat(...nals.map(nal => concat(u32(nal.length), nal)));
  const base = Math.max(0, Math.round(options.timestamp));
  const track = full('tfhd', 0x020000, u32(1));
  const time = full('tfdt', 0x01000000, u32(Math.floor(base / 2 ** 32)), u32(base % 2 ** 32));
  const run = (offset: number) => full('trun', 0x000701, u32(1), u32(offset), u32(DEFAULT_FRAME_DURATION),
    u32(sample.length), u32(options.keyframe ? 0x02000000 : 0x01010000));
  const header = full('mfhd', 0, u32(options.sequence));
  const size = box('moof', header, box('traf', track, time, run(0))).length;
  return concat(box('moof', header, box('traf', track, time, run(size + 8))), box('mdat', sample));
}
