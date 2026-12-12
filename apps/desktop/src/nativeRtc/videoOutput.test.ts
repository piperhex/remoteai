import { afterEach, expect, it, vi } from 'vitest';
import { NativeVideoOutput } from './videoOutput';
import { Presentation } from '../../../../shared/remote-desktop/presentation';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('retains the newest frame during a slow write and closes every displaced frame', async () => {
  vi.useFakeTimers();
  let complete!: () => void;
  const write = vi.fn(() => new Promise<void>(resolve => { complete = resolve; }));
  const writer = { write, abort: async () => {}, releaseLock: vi.fn() };
  class Generator {
    writable = { getWriter: () => writer };
    stop() {}
  }
  vi.stubGlobal('window', { MediaStreamTrackGenerator: Generator });
  let attached = false;
  const stream = { addTrack: () => { attached = true; }, removeTrack: vi.fn(), getTrackById: () => attached };
  const output = new NativeVideoOutput(stream as unknown as MediaStream, vi.fn());
  const frames = [0, 1, 2].map(timestamp => ({ close: vi.fn(), timestamp, displayWidth: 12, displayHeight: 12 }));
  for (const frame of frames) output.render(frame as unknown as VideoFrame);
  await vi.advanceTimersByTimeAsync(1);
  expect(write).toHaveBeenCalledTimes(1);
  complete();
  await Promise.resolve();
  expect(write).toHaveBeenLastCalledWith(frames[2]);
  complete();
  await Promise.resolve();
  expect(output.dropped).toBe(1);
  expect(output.written).toBe(2);
  output.close();
  for (const frame of frames) expect(frame.close).toHaveBeenCalledTimes(1);
});

it('measures compositor cadence, counts one stall under continued input, excludes idle and hidden time', () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const viewer = new Presentation(() => 2);
  viewer.frame(0, 1);
  viewer.input(2000);
  viewer.frame(2010, 2);
  viewer.input(2100); viewer.input(2200); viewer.input(2300); viewer.input(2400);
  viewer.frame(2410, 3);
  viewer.frame(2440, 5);
  expect(viewer.stats(2500)).toMatchObject({ framesPresented: 5, presentedFps: 2,
    maxActiveGapMs: 400, activeFreezeCount: 1, presentationDrops: 2 });
  viewer.suspend();
  viewer.frame(7000, 6);
  expect(viewer.stats(7500).activeFreezeCount).toBe(1);
});
