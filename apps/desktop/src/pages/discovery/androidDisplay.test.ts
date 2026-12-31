// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG, adaptiveSize, filterApps, needsRestart, oriented, scaledSize, selectedAfterClose }
  from '../../../../../shared/android-display/model';
import { codecName, Packets } from '../../../../../shared/android-display/media';
import { InputQueue, keyInput, position } from '../../../../../shared/android-display/input';
import { androidClient, remoteAndroidSource, type AndroidClient, type DisplayRequest, type Session }
  from '../../../../../shared/android-display/protocol';
import { discoveryEntriesFor, discoveryEntries, primaryNavigationPage }
  from '../../../../../shared/navigation/discovery';

const makeTab = (name: string): Session => ({
  id: 'id-' + name, serial: 'one', displayId: 7, config: DEFAULT_CONFIG, connected: true,
  app: { name, package: 'test.' + name, icon: '', version: '1', audio: false },
});
const a = makeTab('Clock');
const b = makeTab('Calc');
const c = makeTab('Music');
const tabs = [a, b, c];

it('registers the desktop tool without changing the older phone list or its navigation', () => {
  expect(discoveryEntriesFor({ 'android-display': true })).toEqual([
    { page: 'android-display', label: 'client.discovery.connectPhone' },
  ]);
  expect(discoveryEntries.map(item => item.page)).not.toContain('android-display');
  expect(primaryNavigationPage('android-display')).toBe('discover');
});

it('searches labels and packages, scopes filters and preserves recency', () => {
  const prefs = { recent: [c.app.package, a.app.package], favorites: [b.app.package] };
  const apps = tabs.map(tab => tab.app);
  const match = (filter: 'all' | 'running' | 'favorites' | 'recent', query = '') =>
    filterApps(apps, [a, b], prefs, { filter, query });
  expect(match('all', ' TEST.c ')).toEqual([a.app, b.app]);
  expect(match('running', 'mus')).toEqual([]);
  expect(match('favorites')).toEqual([b.app]);
  expect(match('recent')).toEqual([c.app, a.app]);
  expect(apps).toEqual([a.app, b.app, c.app]);
});

it('closes a background tab without moving selection and chooses a neighbor for the active tab', () => {
  expect(selectedAfterClose(tabs, a.id, b.id)).toBe(a.id);
  expect(selectedAfterClose(tabs, b.id, b.id)).toBe(c.id);
  expect(selectedAfterClose(tabs, c.id, c.id)).toBe(b.id);
  expect(selectedAfterClose([b], b.id, b.id)).toBe('');
});

it('skips interrupted tabs after a close and retains the nearest one when all displays have stopped', () => {
  const interrupted = { ...b, connected: false };
  const mixed = [a, interrupted, c];
  expect(selectedAfterClose(mixed, a.id, a.id)).toBe(c.id);
  expect(selectedAfterClose(mixed, c.id, c.id)).toBe(a.id);
  expect(selectedAfterClose(mixed, b.id, a.id)).toBe(b.id);
  expect(selectedAfterClose([a, interrupted], a.id, a.id)).toBe(b.id);
});

it('keeps pixel aspect at fit, original and enlarged sizes and restarts for creation-time options', () => {
  const narrow = { width: 450, height: 640 };
  expect(scaledSize(DEFAULT_CONFIG, narrow, 0)).toEqual({ width: 360, height: 640 });
  expect(scaledSize(DEFAULT_CONFIG, narrow, 1)).toEqual({ width: 720, height: 1280 });
  const landscape = oriented(DEFAULT_CONFIG, true);
  expect(scaledSize(landscape, narrow, 1.5)).toEqual({ width: 1920, height: 1080 });
  expect(needsRestart(landscape, DEFAULT_CONFIG)).toBe(false);
  expect(needsRestart(landscape, { ...landscape, fps: 30 })).toBe(true);
  expect(needsRestart(landscape, { ...landscape, dpi: 290 })).toBe(true);
  expect(needsRestart(landscape, { ...landscape, bitrate: 4_000_000 })).toBe(true);
  const computer = { ...landscape, computerInput: true };
  expect(needsRestart(landscape, { ...landscape, computerInput: false })).toBe(false);
  expect(needsRestart(landscape, computer)).toBe(true);
  expect(needsRestart(computer, oriented(computer, false))).toBe(false);
  expect(needsRestart(computer, DEFAULT_CONFIG)).toBe(true);
  for (const density of [0.75, 1, 1.25, 4]) for (const wide of [false, true]) {
    const size = adaptiveSize(wide, narrow, density);
    expect(size.width > size.height).toBe(wide);
    expect(size.width % 8 + size.height % 8).toBe(0);
    expect(Math.min(size.width, size.height)).toBeGreaterThanOrEqual(320);
  }
});

it('switches the display axes without changing encoding or adaptive sizing preferences', () => {
  const custom = { ...DEFAULT_CONFIG, width: 600, height: 960, fit: true, dpi: 240, fps: 30 };
  const wide = oriented(custom, true);
  expect(wide).toEqual({ ...custom, width: 960, height: 600 });
  expect(oriented(wide, true)).toEqual(wide);
  expect(oriented(wide, false)).toEqual(custom);
  const square = { ...custom, width: 960 };
  for (const landscape of [false, true]) {
    const result = oriented(square, landscape);
    expect(result.width).not.toBe(result.height);
    expect(result.width > result.height).toBe(landscape);
    expect(needsRestart(square, result)).toBe(false);
  }
});

it('reads split frame headers, resets truncated frames and uses the actual H.264 SPS profile', () => {
  const decode = new Packets();
  const raw = new Uint8Array([1, 0, 0, 0, 8, 2, 208, 5, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0, 0, 1, 103, 100, 0, 40]);
  const frames = vi.fn();
  const part = (from: number, end?: number) => new Uint8Array([0, ...raw.slice(from, end)]);
  decode.receive(part(0, 5), frames);
  decode.receive(part(5, 20), frames);
  expect(frames).not.toHaveBeenCalled();
  decode.receive(part(20), frames);
  expect(frames).toHaveBeenCalledWith({ kind: 1, width: 720, height: 1280, time: 258, data: raw.slice(17) });
  decode.receive(part(0, 22), frames);
  decode.receive(new Uint8Array([1, ...raw, ...raw]), frames);
  expect(frames).toHaveBeenCalledTimes(3);
  expect(codecName('h264', raw.slice(17))).toEqual('avc1.640028');
  expect(codecName('vp8', raw.slice(17))).toBe('vp8');
  expect(() => codecName('h264', raw.slice(0, 10))).toThrow('client.androidDisplay.decoder');
  raw[1] = 0xff;
  expect(() => decode.receive(part(0), frames)).toThrow('client.androidDisplay.disconnected');
});

it('maps only canvas pixels, clamps captured drags, and keeps platform shortcuts local', () => {
  const canvas = document.createElement('canvas');
  canvas.width = 720;
  canvas.height = 1280;
  canvas.getBoundingClientRect = () => new DOMRect(100, 50, 360, 640);
  expect(position(canvas, { clientX: 280, clientY: 370 })).toMatchObject({ x: 360, y: 640 });
  expect(position(canvas, { clientX: -1, clientY: 900 })).toMatchObject({ x: 0, y: 1279 });
  canvas.width = 1280;
  canvas.height = 720;
  canvas.getBoundingClientRect = () => new DOMRect(38, 122, 640, 360);
  expect(position(canvas, { clientX: 518, clientY: 212 })).toEqual({ x: 960, y: 180, width: 1280, height: 720 });
  const key = (key: string, props = {}) => keyInput(new KeyboardEvent('keydown', { key, ...props }), true);
  expect(key('7')).toMatchObject({ code: 14, kind: 'key' });
  expect(key('a', { ctrlKey: true })).toMatchObject({ code: 29, meta: 4096 });
  expect(key('a', { metaKey: true })).toBeUndefined();
  expect(key('Tab')).toBeUndefined();
  expect(key('a', { isComposing: true })).toBeUndefined();
});

it('discards unsent input on switch even when the old host request resolves late', async () => {
  let resume = () => {};
  const first = new Promise<void>(resolve => { resume = resolve; });
  const requests: DisplayRequest[] = [];
  const call = vi.fn(async (req: DisplayRequest) => {
    requests.push(req);
    if (requests.length === 1) await first;
  });
  const client = androidClient(call as AndroidClient['call']);
  const error = vi.fn();
  const old = new InputQueue(client, { id: a.id, binding: 'left' }, error);
  const next = new InputQueue(client, { id: b.id, binding: 'right' }, error);
  old.back();
  old.stop();
  next.back();
  resume();
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  expect(requests.map(req => req.action === 'input' && [req.id, req.binding, req.sequence]))
    .toEqual([[a.id, 'left', 1], [b.id, 'right', 1], [b.id, 'right', 2]]);
  expect(error).not.toHaveBeenCalled();
});

it('does not fall back to local ADB for offline, missing or legacy remote hosts', () => {
  const client = androidClient(vi.fn());
  const host = { deviceId: 'one', name: 'one', platform: 'Windows', online: true };
  const ready = { ready: true, androidDisplaySupported: true };
  expect(remoteAndroidSource(undefined, ready, client).client).toBeUndefined();
  expect(remoteAndroidSource({ ...host, online: false }, ready, client).client).toBeUndefined();
  expect(remoteAndroidSource(host, { ready: true }, client).issue).toBe('client.androidDisplay.update');
  expect(remoteAndroidSource(host, ready, client).client).toBe(client);
});

it('separates a tap from immediately following keyboard input and cancels delayed keys on switch', async () => {
  vi.useFakeTimers();
  try {
    const batches: string[][] = [];
    const call = async (req: DisplayRequest) => {
      if (req.action === 'input') batches.push(req.events.map(input => input.kind));
    };
    const client = androidClient(call as AndroidClient['call']);
    const typeAfterTap = () => {
      const queue = new InputQueue(client, { id: a.id, binding: 'left' }, vi.fn());
      const point = { x: 60, y: 120, width: 720, height: 1280 };
      queue.send({ kind: 'touch', action: 0, ...point });
      queue.send({ kind: 'touch', action: 1, ...point });
      queue.send({ kind: 'key', code: 10, down: true, meta: 0 });
      queue.send({ kind: 'key', code: 10, down: false, meta: 0 });
      return queue;
    };
    const first = typeAfterTap();
    await vi.advanceTimersByTimeAsync(5);
    expect(batches).toEqual([['touch'], ['touch']]);
    first.stop();
    await vi.advanceTimersByTimeAsync(100);
    expect(batches).toHaveLength(2);
    typeAfterTap();
    await vi.advanceTimersByTimeAsync(100);
    expect(batches.slice(2)).toEqual([['touch'], ['touch'], ['key', 'key']]);
  } finally { vi.useRealTimers(); }
});
