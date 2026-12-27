// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { VideoView } from '../../../../../shared/android-display/media';
import { FrameRate } from '../../../../../shared/android-display/frameRate';
import { DEFAULT_CONFIG } from '../../../../../shared/android-display/model';
import { androidClient, type AndroidClient, type DisplayRequest } from '../../../../../shared/android-display/protocol';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('smooths timer-boundary bursts without treating the configured maximum as measured FPS', () => {
  const meter = new FrameRate();
  const readings = [25, 23, 24, 22, 25, 24, 24, 23, 24, 25, 24, 21, 24, 25];
  expect(readings.map(frames => meter.sample(frames, 1000))).toEqual([25, 25, ...Array(12).fill(24)]);
  expect(meter.sample(30, 1000)).toBe(30);
  expect(meter.sample(60, 1000)).toBe(60);
  expect(meter.sample(12, 1000)).toBe(12);
  expect(meter.sample(0, 1000)).toBe(0);
  expect(meter.sample(1, 1500)).toBe(1);
  expect(meter.sample(14, 1000)).toBe(14);
});

it('confirms small changes but ignores isolated one-frame fluctuations', () => {
  const meter = new FrameRate();
  const video = [24, 23, 22, 25, 24, 24, 22, 25, 24, 24, 24, 22, 25, 24];
  expect(video.map(frames => meter.sample(frames, 1000))).toEqual(Array(video.length).fill(24));
  for (let i = 0; i < 5; i++) meter.sample(23, 1000);
  expect(meter.sample(23, 1000)).toBe(23);
});

it('weights FPS by time, ages out small changes and discards stale samples', () => {
  const meter = new FrameRate();
  expect(meter.sample(30, 1000)).toBe(30);
  expect(meter.sample(36, 1500)).toBe(26);
  for (let i = 0; i < 5; i++) meter.sample(25, 1000);
  expect(meter.sample(25, 1000)).toBe(25);
  expect(meter.sample(69, 3000)).toBe(23);
  expect(meter.sample(21, 1000)).toBe(21);
  meter.reset();
  expect(meter.sample(24, 1000)).toBe(24);
});

function pending<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

const keyFrame = new Uint8Array([
  0, 1, 0, 0, 0, 8, 2, 208, 5, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 1, 103, 100, 0, 40,
]);

function viewer(client: AndroidClient, id: string) {
  const canvas = document.createElement('canvas');
  const context = { drawImage: vi.fn() };
  vi.spyOn(canvas, 'getContext').mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const host = {
    client, canvas, volume: 0.8, ready: vi.fn(), stats: vi.fn(), error: vi.fn(), audioOff: vi.fn(), bound: vi.fn(),
    session: { id, displayId: 4, serial: 'phone', config: DEFAULT_CONFIG, connected: true,
      app: { name: id, package: id, version: '1', icon: '', audio: false } },
  };
  return { view: new VideoView(host), host, context };
}

it('serializes late attachments only for the same display across unmount and rapid A-B-A changes', async () => {
  vi.stubGlobal('VideoDecoder', class {});
  const first = pending<{ binding: string }>();
  const reading = pending<Uint8Array>();
  const attach: string[] = [];
  const call = vi.fn(async (req: DisplayRequest) => {
    if (req.action !== 'attach') return;
    attach.push(req.id);
    return attach.length === 1 ? first.promise : { binding: 'new-' + req.id };
  });
  const client = androidClient(call as AndroidClient['call'], () => reading.promise);
  const a = viewer(client, 'A');
  const b = viewer(client, 'B');
  const again = viewer(client, 'A');
  const old = a.view.start();
  await vi.waitFor(() => expect(attach).toEqual(['A']));
  a.view.stop();
  const other = b.view.start();
  await vi.waitFor(() => expect(b.host.bound).toHaveBeenCalledWith({ id: 'B', binding: 'new-B' }));
  b.view.stop();
  const latest = again.view.start();
  await Promise.resolve();
  expect(attach).toEqual(['A', 'B']);
  first.resolve({ binding: 'old-A' });
  await old;
  await vi.waitFor(() => expect(again.host.bound).toHaveBeenCalledWith({ id: 'A', binding: 'new-A' }));
  expect(call).toHaveBeenCalledWith({ action: 'detach', id: 'A', binding: 'old-A' });
  expect(a.host.bound).not.toHaveBeenCalled();
  again.view.stop();
  reading.resolve(new Uint8Array([0]));
  await Promise.all([other, latest]);
  expect(attach).toEqual(['A', 'B', 'A']);
  expect(again.host.error).not.toHaveBeenCalled();
});

it('re-arms key-frame recovery after a queue reset and ignores output from an obsolete decoder', async () => {
  vi.useFakeTimers();
  const frame = { displayWidth: 720, displayHeight: 1280, close: vi.fn() } as unknown as VideoFrame;
  let late!: () => void;
  vi.stubGlobal('VideoDecoder', class {
    constructor({ output }: VideoDecoderInit) { late = () => output(frame); }
    configure() {}
    decode() { late(); }
    close() {}
  });
  vi.stubGlobal('EncodedVideoChunk', class {});
  const last = pending<Uint8Array>();
  const call = vi.fn(async () => ({ binding: 'current' }));
  const client = androidClient(call as AndroidClient['call'], async ({ sequence }) => {
    if (sequence === 1) return keyFrame;
    if (sequence === 2) return new Uint8Array([1]);
    return last.promise;
  });
  const { view, host, context } = viewer(client, 'A');
  const session = view.start();
  await vi.advanceTimersByTimeAsync(1);
  expect(context.drawImage).toHaveBeenCalledOnce();
  late();
  expect(context.drawImage).toHaveBeenCalledOnce();
  expect(frame.close).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1900);
  expect(call).toHaveBeenCalledWith({ action: 'reset', id: 'A', binding: 'current' });
  view.stop();
  last.resolve(keyFrame);
  await session;
  expect(host.error).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

function observeDecoders() {
  const counts = { open: 0, frames: 0, released: 0, late: () => {} };
  vi.stubGlobal('EncodedVideoChunk', class {});
  vi.stubGlobal('VideoDecoder', class {
    constructor({ output }: VideoDecoderInit) {
      counts.open++;
      counts.late = () => {
        counts.frames++;
        output({ displayWidth: 720, displayHeight: 1280, close: () => { counts.released++; } } as VideoFrame);
      };
    }
    configure() {}
    decode() { counts.late(); }
    close() { counts.open--; }
  });
  return counts;
}

it('measures drawn frames and forgets the unfinished interval when the decoder is replaced', async () => {
  vi.useFakeTimers({ toFake: ['performance', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  const counts = observeDecoders();
  const reset = pending<Uint8Array>();
  const last = pending<Uint8Array>();
  const call = vi.fn(async () => ({ binding: 'viewer' }));
  const client = androidClient(call as AndroidClient['call'], async ({ sequence }) => {
    if (sequence === 1) return keyFrame;
    return sequence === 2 ? reset.promise : last.promise;
  });
  const { view, host } = viewer(client, 'meter');
  const running = view.start();
  await vi.advanceTimersByTimeAsync(1);
  for (let i = 1; i < 24; i++) counts.late();
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.stats).toHaveBeenLastCalledWith({ width: 720, height: 1280, fps: 24, rate: '0.00' });
  for (let i = 0; i < 12; i++) counts.late();
  await vi.advanceTimersByTimeAsync(500);
  const next = keyFrame.slice();
  next[0] = 1;
  reset.resolve(next);
  await vi.advanceTimersByTimeAsync(1);
  for (let i = 1; i < 21; i++) counts.late();
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.stats).toHaveBeenCalledTimes(2);
  expect(host.stats).toHaveBeenLastCalledWith(expect.objectContaining({ fps: 21 }));
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.stats).toHaveBeenLastCalledWith(expect.objectContaining({ fps: 0 }));
  view.stop();
  last.resolve(keyFrame);
  await running;
  expect(vi.getTimerCount()).toBe(0);
});

it('releases frames, decoders, readers and timers across repeated handoffs of a static display', async () => {
  vi.useFakeTimers();
  const counts = observeDecoders();
  const reads = new Map<string, ReturnType<typeof pending<Uint8Array>>>();
  let serial = 0;
  const call = async (req: DisplayRequest) => {
    if (req.action === 'attach') {
      const binding = 'lease-' + ++serial;
      reads.set(binding, pending<Uint8Array>());
      return { binding };
    }
    if (req.action !== 'detach') throw new Error(req.action);
    reads.get(req.binding)!.resolve(keyFrame);
    reads.delete(req.binding);
  };
  const client = androidClient(call as AndroidClient['call'], async ({ sequence, binding }) =>
    sequence === 1 ? keyFrame : reads.get(binding)!.promise);
  let previous: VideoView | undefined;
  for (let i = 0; i < 64; i++) {
    const { view, host, context } = viewer(client, 'static');
    const running = view.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(host.ready).toHaveBeenCalledOnce();
    expect(counts.open).toBe(previous ? 2 : 1);
    previous?.stop();
    view.suspend();
    // The decoder can still complete work that was submitted before the freeze.
    counts.late();
    await running;
    expect(context.drawImage).toHaveBeenCalledOnce();
    expect(host.error).not.toHaveBeenCalled();
    expect(reads.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    previous = view;
  }
  previous?.stop();
  expect(counts.open).toBe(0);
  expect(counts.frames).toBe(128);
  expect(counts.released).toBe(counts.frames);
});

/** One host read can contain a key and many dependent frames after a slow window launch. */
function burstPlayer() {
  vi.useFakeTimers();
  const key = keyFrame.slice(1);
  const delta = key.slice();
  delta[0] = 2;
  const burst = new Uint8Array(1 + key.length * 20);
  for (let i = 0; i < 20; i++) burst.set(i ? delta : key, 1 + i * key.length);
  const received: EncodedVideoChunkType[] = [];
  const closed = vi.fn();
  const released = vi.fn();
  let drain = () => {};
  vi.stubGlobal('EncodedVideoChunk', class {
    readonly type: EncodedVideoChunkType;
    constructor(chunk: EncodedVideoChunkInit) { this.type = chunk.type; }
  });
  vi.stubGlobal('VideoDecoder', class {
    decodeQueueSize = 0;
    ondequeue?: () => void;
    constructor({ output }: VideoDecoderInit) {
      drain = () => {
        while (this.decodeQueueSize > 0) {
          this.decodeQueueSize--;
          output({ displayWidth: 720, displayHeight: 1280, close: released } as unknown as VideoFrame);
        }
        this.ondequeue?.();
      };
    }
    configure() {}
    decode(chunk: EncodedVideoChunk) { received.push(chunk.type); this.decodeQueueSize++; }
    close() { closed(); }
  });
  const last = pending<Uint8Array>();
  const call = vi.fn(async () => ({ binding: 'burst' }));
  const read = vi.fn<AndroidClient['read']>(async reader => reader.sequence === 1 ? burst : last.promise);
  const { view, host } = viewer(androidClient(call as AndroidClient['call'], read), 'A');
  const running = view.start();
  const finish = async () => { view.stop(); last.resolve(burst); await running; };
  return { view, host, call, read, received, released, closed, drain: () => drain(), finish };
}

it('decodes a burst in order without throwing away the first frame or accumulating more reads', async () => {
  const player = burstPlayer();
  await vi.advanceTimersByTimeAsync(1);
  expect(player.read).toHaveBeenCalledOnce();
  expect(player.received.length).toBeLessThan(20);
  expect(player.closed).not.toHaveBeenCalled();
  for (let i = 0; i < 20; i++) {
    player.drain();
    await vi.advanceTimersByTimeAsync(1);
  }
  expect(player.host.ready).toHaveBeenCalledOnce();
  expect(player.received).toEqual(['key', ...Array(19).fill('delta')]);
  expect(player.released).toHaveBeenCalledTimes(20);
  expect(player.read).toHaveBeenCalledTimes(2);
  expect(player.call).toHaveBeenCalledOnce();
  await player.finish();
  expect(player.closed).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels a pending decoder wait on migration and never submits the rest of the batch', async () => {
  const player = burstPlayer();
  await vi.advanceTimersByTimeAsync(1);
  const accepted = player.received.length;
  player.view.suspend();
  expect(vi.getTimerCount()).toBe(0);
  player.drain();
  await player.finish();
  expect(player.read).toHaveBeenCalledOnce();
  expect(player.received).toHaveLength(accepted);
  expect(player.host.ready).not.toHaveBeenCalled();
  expect(player.host.error).not.toHaveBeenCalled();
});

it('still recovers from a decoder which never frees a slot', async () => {
  const player = burstPlayer();
  await vi.advanceTimersByTimeAsync(1);
  expect(player.closed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(player.closed).toHaveBeenCalledOnce();
  expect(player.call).toHaveBeenCalledWith({ action: 'reset', id: 'A', binding: 'burst' });
  expect(player.host.ready).not.toHaveBeenCalled();
  await player.finish();
  expect(vi.getTimerCount()).toBe(0);
});
