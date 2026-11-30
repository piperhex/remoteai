import { expect, it } from 'vitest';
import { h264Dimensions, nalUnits } from './h264';

it('parses three/four byte start codes without treating escaped zeros as boundaries', () => {
  expect(nalUnits(Uint8Array.of(0, 0, 0, 1, 0x67, 0, 0, 3, 1, 0, 0, 1, 0x68)))
    .toEqual([Uint8Array.of(0x67, 0, 0, 3, 1), Uint8Array.of(0x68)]);
});
it('rejects truncated and unbounded parameter sets before initializing a decoder', () => {
  for (const sps of [new Uint8Array(), Uint8Array.of(0x67, 66), new Uint8Array(64)]) {
    expect(() => h264Dimensions(sps)).toThrow('INVALID_RECORD');
  }
});
