import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DesktopVideoDecoder } from './videoDecoder';

const decoders: Decoder[] = [];
class Decoder {
  state = 'unconfigured';
  decodeQueueSize = 0;
  ondequeue?: () => void;
  readonly chunks: EncodedVideoChunkInit[] = [];
  constructor(readonly init: VideoDecoderInit) { decoders.push(this); }
  configure() { this.state = 'configured'; }
  decode(chunk: EncodedVideoChunkInit) { this.chunks.push(chunk); this.decodeQueueSize++; }
  close() { this.state = 'closed'; }
  drain() {
    const count = this.decodeQueueSize;
    this.decodeQueueSize = 0;
    for (let i = 0; i < count; i++) this.init.output({ close: vi.fn() } as unknown as VideoFrame);
    this.ondequeue?.();
  }
}

const request = vi.fn();
let video: DesktopVideoDecoder;
const send = (timestamp: number, keyframe = false) => video.receive({
  kind: 'media', track: 'test', codec: 'video/h264', sampleRate: 90000, channels: 0, keyframe, timestamp,
}, Uint8Array.of(1, 2, 3));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('VideoDecoder', Decoder);
  vi.stubGlobal('EncodedVideoChunk', class { constructor(chunk: EncodedVideoChunkInit) { return chunk; } });
  request.mockClear();
  decoders.length = 0;
  video = new DesktopVideoDecoder('no-preference', frame => frame.close(), request);
});
afterEach(() => { video.close(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it.each([6, 10, 20, 32])('drains a %i frame burst in order without waiting on the media input path', async count => {
  send(0, true);
  for (let i = 1; i <= count; i++) send(i);
  expect(decoders).toHaveLength(0);
  await Promise.resolve();
  for (let i = 0; i < 10; i++) {
    expect(decoders[0].decodeQueueSize).toBeLessThanOrEqual(4);
    decoders[0].drain();
    await Promise.resolve();
  }
  expect(decoders[0].chunks.map(chunk => chunk.timestamp)).toEqual(Array.from({ length: count + 1 }, (_, i) => i));
  expect(video.stats()).toMatchObject({ decoderQueue: 0, decoderResets: 0, decoderDrops: 0 });
  expect(request).not.toHaveBeenCalled();
});

it('uses the newest pending key after a sustained stall and ignores stale decoder callbacks', async () => {
  for (let i = 0; i < 12; i++) send(i, i % 4 === 0);
  await vi.advanceTimersByTimeAsync(185);
  expect(decoders[0].state).toBe('closed');
  expect(decoders[1].chunks.map(chunk => chunk.timestamp)).toEqual([8, 9, 10, 11]);
  decoders[0].init.error(new DOMException());
  expect(request).not.toHaveBeenCalled();
  decoders[1].drain();
  expect(video.stats()).toMatchObject({ decoderResets: 1, decoderDrops: 8 });
});

it('recovers a silent decoder without more input and coalesces requests while waiting', async () => {
  send(0, true);
  await vi.advanceTimersByTimeAsync(420);
  send(1); send(2);
  expect(request).toHaveBeenCalledTimes(1);
  expect(video.stats()).toMatchObject({ waitingForKeyframe: true, keyframeWaitMs: 20 });
  send(3, true); send(4);
  await Promise.resolve();
  expect(decoders[1].chunks.map(chunk => chunk.timestamp)).toEqual([3, 4]);
  video.close();
  await vi.advanceTimersByTimeAsync(1000);
  expect(request).toHaveBeenCalledTimes(1);
});

it('bounds queued references even if a decoder consumes chunks without producing frames', async () => {
  send(0, true);
  for (let i = 1; i <= 32; i++) {
    await Promise.resolve();
    decoders[0].decodeQueueSize = 0;
    send(i);
  }
  expect(decoders[0].chunks).toHaveLength(12);
  for (let i = 33; i <= 90; i++) send(i);
  expect(video.stats()).toMatchObject({ waitingForKeyframe: true, decoderQueue: 0 });
  expect(request).toHaveBeenCalledTimes(1);
});
