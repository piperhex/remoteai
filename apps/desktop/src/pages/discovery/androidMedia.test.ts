// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { VideoView } from '../../../../../shared/android-display/media';
import { DEFAULT_CONFIG } from '../../../../../shared/android-display/model';
import { androidClient, type AndroidClient, type DisplayRequest } from '../../../../../shared/android-display/protocol';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function pending<T>() {
  let resolve!: (result: T) => void;
  const promise = new Promise<T>(complete => { resolve = complete; });
  return { promise, resolve };
}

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
  const key = new Uint8Array([0, 1, 0, 0, 0, 8, 2, 208, 5, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 1, 103, 100, 0, 40]);
  const last = pending<Uint8Array>();
  const call = vi.fn(async () => ({ binding: 'current' }));
  const client = androidClient(call as AndroidClient['call'], async ({ sequence }) => {
    if (sequence === 1) return key;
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
  last.resolve(key);
  await session;
  expect(host.error).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
