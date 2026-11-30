/** Annex B access units from the client's RTP receiver. Parameter sets remain untrusted input. */
export function nalUnits(bytes: Uint8Array): Uint8Array[] {
  const starts: { offset: number; data: number }[] = [];
  for (let index = 0; index + 3 < bytes.length; index++) {
    if (bytes[index] || bytes[index + 1]) continue;
    const size = bytes[index + 2] === 1 ? 3 : bytes[index + 2] === 0 && bytes[index + 3] === 1 ? 4 : 0;
    if (size) { starts.push({ offset: index, data: index + size }); index += size - 1; }
  }
  return starts.map((start, index) => bytes.subarray(start.data, starts[index + 1]?.offset ?? bytes.length))
    .filter(nal => nal.length > 0);
}

class Bits {
  private offset = 0;
  private readonly bytes: number[];
  constructor(nal: Uint8Array) {
    this.bytes = Array.from(nal).filter((byte, index) =>
      !(byte === 3 && index >= 2 && !nal[index - 1] && !nal[index - 2]));
  }
  read(count: number) {
    if (this.offset + count > this.bytes.length * 8) throw new Error('INVALID_RECORD');
    let result = 0;
    for (let index = 0; index < count; index++) {
      result = result * 2 + (this.bytes[this.offset >> 3] >> (7 - (this.offset++ & 7)) & 1);
    }
    return result;
  }
  unsigned() {
    let zeros = 0;
    while (!this.read(1)) { if (++zeros > 24) throw new Error('INVALID_RECORD'); }
    return 2 ** zeros - 1 + this.read(zeros);
  }
  signed() { const value = this.unsigned(); return value & 1 ? (value + 1) / 2 : -value / 2; }
}

function chromaFormat(bits: Bits, profile: number) {
  if (![100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) return 1;
  const chroma = bits.unsigned();
  if (chroma > 3) throw new Error('INVALID_RECORD');
  if (chroma === 3) bits.read(1);
  bits.unsigned(); bits.unsigned(); bits.read(1);
  if (bits.read(1)) for (let index = 0; index < (chroma === 3 ? 12 : 8); index++) {
    if (bits.read(1)) scalingList(bits, index < 6 ? 16 : 64);
  }
  return chroma;
}

function scalingList(bits: Bits, count: number) {
  let last = 8, next = 8;
  for (let index = 0; index < count; index++) {
    if (next) next = (last + bits.signed() + 256) % 256;
    last = next || last;
  }
}

export function h264Dimensions(sps: Uint8Array) {
  const bits = new Bits(sps.subarray(1));
  const profile = bits.read(8); bits.read(16); bits.unsigned();
  const chroma = chromaFormat(bits, profile);
  bits.unsigned();
  const order = bits.unsigned();
  if (order === 0) bits.unsigned();
  else if (order === 1) {
    bits.read(1); bits.signed(); bits.signed();
    const cycle = bits.unsigned();
    if (cycle > 256) throw new Error('INVALID_RECORD');
    for (let index = 0; index < cycle; index++) bits.signed();
  } else if (order !== 2) throw new Error('INVALID_RECORD');
  bits.unsigned(); bits.read(1);
  let width = (bits.unsigned() + 1) * 16;
  const rows = bits.unsigned() + 1, frames = bits.read(1);
  let height = rows * 16 * (2 - frames);
  if (!frames) bits.read(1);
  bits.read(1);
  if (bits.read(1)) {
    const unitX = chroma === 1 || chroma === 2 ? 2 : 1;
    const unitY = (chroma === 1 ? 2 : 1) * (2 - frames);
    width -= (bits.unsigned() + bits.unsigned()) * unitX;
    height -= (bits.unsigned() + bits.unsigned()) * unitY;
  }
  if (width < 1 || height < 1 || width > 16384 || height > 16384) throw new Error('INVALID_RECORD');
  return { width, height };
}
