import { concat } from './h264Mp4';

function unsigned(value: number) {
  const bytes: number[] = [value & 255];
  while ((value = Math.floor(value / 256))) bytes.unshift(value & 255);
  return Uint8Array.from(bytes);
}
function size(value: number) {
  let count = 1;
  while (value >= 2 ** (7 * count) - 1) count++;
  const bytes = new Uint8Array(count);
  for (let index = count - 1; index >= 0; index--) { bytes[index] = value & 255; value = Math.floor(value / 256); }
  bytes[0] |= 1 << (8 - count); return bytes;
}
function element(id: number, bytes: Uint8Array) { return concat(unsigned(id), size(bytes.length), bytes); }
const number = (id: number, value: number) => element(id, unsigned(value));
const text = (id: number, value: string) => element(id, new TextEncoder().encode(value));
function sampleRate(rate: number) { const bytes = new Uint8Array(8); new DataView(bytes.buffer).setFloat64(0, rate); return bytes; }

export function opusInitialization(channels: number) {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode('OpusHead')); head[8] = 1; head[9] = channels;
  const view = new DataView(head.buffer); view.setUint32(12, 48000, true);
  const ebml = element(0x1a45dfa3, concat(number(0x4286, 1), number(0x42f7, 1), number(0x42f2, 4),
    number(0x42f3, 8), text(0x4282, 'webm'), number(0x4287, 4), number(0x4285, 2)));
  const info = element(0x1549a966, concat(number(0x2ad7b1, 1_000_000), text(0x4d80, 'Remote AI'),
    text(0x5741, 'Remote AI')));
  const audio = element(0xe1, concat(element(0xb5, sampleRate(48000)), number(0x9f, channels)));
  const tracks = element(0x1654ae6b, element(0xae, concat(number(0xd7, 1), number(0x73c5, 1), number(0x83, 2),
    text(0x86, 'A_OPUS'), element(0x63a2, head), number(0x56aa, 0), number(0x56bb, 80_000_000), audio)));
  return concat(ebml, unsigned(0x18538067), Uint8Array.of(1, 255, 255, 255, 255, 255, 255, 255), info, tracks);
}

export function opusCluster(bytes: Uint8Array, timestamp: number) {
  return element(0x1f43b675, concat(number(0xe7, Math.max(0, Math.round(timestamp / 1000))),
    element(0xa3, concat(Uint8Array.of(0x81, 0, 0, 0x80), bytes))));
}
