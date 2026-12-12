import { afterEach, expect, it, vi } from 'vitest';
import { DesktopDecoderRecovery } from '../../../../shared/remote-desktop/decoderRecovery';
import { DesktopDisplaySession } from '../../../../shared/remote-desktop/displaySession';
import { validateSettings, type DesktopSettings } from '../../../../shared/remote-desktop/protocol';
import type { VideoCounters } from '../../../../shared/remote-desktop/videoCounters';

const manual: DesktopSettings = { quality: 'original', fps: 120, displayId: 'monitor' };
// A failed Android MediaCodec.start produced no framesReceived or frameWidth despite jitter
// buffer handoffs and five new PLIs per second in each of three lossless 1440p trials.
function stalled(second: number): VideoCounters {
  return { packetsReceived: 3229 * second, bytesReceived: 1455683 * second, packetsLost: 0,
    framesReceived: 0, framesDecoded: 0, jitterBufferEmittedCount: second, pliCount: second * 5 };
}
function sampleWindow(decoder: DesktopDecoderRecovery, width: number, start = 1,
  report: (second: number) => VideoCounters = stalled) {
  return Array.from({ length: 4 }, (_, index) => start + index)
    .map(second => decoder.sample(report(second), width, second * 1000)).filter(Boolean);
}

function strongFailure(second: number): VideoCounters {
  return { ...stalled(second), pliCount: second * 3, jitterBufferEmittedCount: second * 2 };
}

it('acts after two lossless startup intervals at 1900ms but never accelerates the compatible peer rebuild', () => {
  const decoder = new DesktopDecoderRecovery();
  expect(decoder.sample(strongFailure(1), 2304, 0)).toBeUndefined();
  expect(decoder.sample(strongFailure(2), 2304, 950)).toBeUndefined();
  expect(decoder.sample(strongFailure(3), 2304, 1900)).toBe('limit');
  expect(decoder.sample(strongFailure(4), 1920, 2900)).toBeUndefined();
  expect(decoder.sample(strongFailure(5), 1920, 3900)).toBeUndefined();
  expect(decoder.sample(strongFailure(6), 1920, 4900)).toBeUndefined();
  expect(decoder.sample(strongFailure(7), 1920, 5900)).toBe('reconnect');
});

it('requires every early startup signal and a continuous history without a picture', () => {
  const single = new DesktopDecoderRecovery();
  single.sample(strongFailure(1), 2560, 0);
  expect(single.sample(strongFailure(3), 2560, 2000)).toBeUndefined();
  for (const scenario of ['short', 'lost', 'requests', 'deliveries', 'rendered', 'decoded', 'reset']) {
    const decoder = new DesktopDecoderRecovery();
    if (scenario === 'rendered') decoder.rendered();
    if (scenario === 'reset') decoder.sample({ ...strongFailure(1), framesDecoded: 20 }, 2560, 0);
    const report = (second: number) => ({ ...strongFailure(second), framesDecoded: scenario === 'decoded' ? 1 : 0,
      packetsLost: scenario === 'lost' ? 1 : 0 });
    decoder.sample(report(1), 2560, 1000);
    decoder.sample(report(2), 2560, 2000);
    const last = report(3);
    if (scenario === 'requests') last.pliCount = 8;
    if (scenario === 'deliveries') last.jitterBufferEmittedCount = 5;
    expect(decoder.sample(last, 2560, scenario === 'short' ? 2899 : 3000), scenario).toBeUndefined();
  }
});

it('caps one failed decoder then permits one peer rebuild, retaining FPS and codec through reconnects', () => {
  const decoder = new DesktopDecoderRecovery();
  expect(decoder.capture(manual)).toEqual(manual);
  expect(sampleWindow(decoder, 2560)).toEqual(['limit']);
  expect(sampleWindow(decoder, 2560, 5)).toEqual([]);
  expect(sampleWindow(decoder, 1920, 9)).toEqual(['reconnect']);
  expect(sampleWindow(decoder, 1920, 13)).toEqual([]);
  expect(sampleWindow(decoder, 2560, 17)).toEqual([]);
  const original: DesktopSettings = { ...manual, videoCodecs: ['h265', 'h264'] };
  expect(validateSettings(decoder.capture(original))).toEqual({ ...original, quality: 'clear' });
  expect(decoder.capture({ fps: 144, quality: 'auto' })).toEqual({
    fps: 144, quality: 'clear', adaptiveResolution: true,
  });
  expect(decoder.capture({ fps: 60, quality: 'smooth' })).toEqual({ fps: 60, quality: 'smooth' });
  expect(new DesktopDecoderRecovery().capture(manual)).toEqual(manual);
});

it('leaves idle, unhealthy, missing or inconsistent reports alone and waits out transient stalls', () => {
  const scenarios: ((second: number) => VideoCounters)[] = [
    () => stalled(1),
    second => ({ ...stalled(second), packetsLost: second * 300 }),
    second => ({ ...stalled(second), pliCount: 0 }),
    second => ({ ...stalled(second), jitterBufferEmittedCount: 0 }),
    second => ({ ...stalled(second), framesDecoded: undefined }),
    second => ({ ...stalled(second), framesDecoded: second }),
    second => stalled(second === 3 ? 1 : second),
    second => ({ ...stalled(second), framesDecoded: second === 4 ? 1 : 0 }),
  ];
  for (const report of scenarios) expect(sampleWindow(new DesktopDecoderRecovery(), 2560, 1, report)).toEqual([]);
  for (const width of [0, 1280, 1920]) expect(sampleWindow(new DesktopDecoderRecovery(), width)).toEqual([]);
  const delayed = new DesktopDecoderRecovery();
  delayed.sample(stalled(1), 2560, 1000);
  expect(delayed.sample(stalled(9), 2560, 9000)).toBeUndefined();
});

it('starts a fresh evidence window once loss clears, including a stalled resolution change mid-call', () => {
  let visible = false;
  const decoder = new DesktopDecoderRecovery(() => visible);
  expect(sampleWindow(decoder, 2560)).toEqual([]);
  visible = true;
  const recovering = (second: number) => ({ ...stalled(second), framesDecoded: 120,
    packetsLost: Math.min(second, 8) * 50 });
  expect(sampleWindow(decoder, 2560, 5, recovering)).toEqual([]);
  expect(sampleWindow(decoder, 2560, 9, recovering)).toEqual(['limit']);
  expect(sampleWindow(decoder, 1920, 13, second => ({ ...recovering(second), framesDecoded: 121 }))).toEqual([]);
  expect(sampleWindow(decoder, 1920, 17, recovering)).toEqual([]);
});

it('cancels pending peer recovery when the native video surface has rendered', () => {
  const decoder = new DesktopDecoderRecovery();
  expect(sampleWindow(decoder, 2560)).toEqual(['limit']);
  decoder.rendered();
  expect(sampleWindow(decoder, 1920, 5)).toEqual([]);
});

async function monitor(decoder?: DesktopDecoderRecovery) {
  vi.useFakeTimers();
  const start = Date.now();
  let decoded = 0;
  const pc = Object.assign(new EventTarget(), {
    close: vi.fn(), setRemoteDescription: vi.fn(), setLocalDescription: vi.fn(),
    createAnswer: vi.fn(async () => ({ sdp: 'answer' })), iceGatheringState: 'complete', connectionState: 'connected',
    getStats: async () => new Map([['video', { id: 'v', type: 'inbound-rtp', kind: 'video', timestamp: Date.now(),
      ...stalled(1 + Math.floor((Date.now() - start) / 1000)), framesDecoded: decoded, framesPerSecond: 120 }]]),
  });
  const channel = Object.assign(new EventTarget(), { readyState: 'open', send: vi.fn(), close: vi.fn() });
  const client = { open: vi.fn(async () => ({ sdp: 'offer', iceServers: [], displayId: manual.displayId })),
    signal: vi.fn(async () => ({ candidates: [] })), close: vi.fn(), settings: vi.fn(async () => {}) };
  const events = { client, createPeer: () => pc as unknown as RTCPeerConnection, stream: vi.fn(),
    stats: vi.fn(), status: vi.fn(), connected: vi.fn(), failed: vi.fn() };
  const session = new DesktopDisplaySession(events, undefined, decoder);
  await session.start(manual);
  pc.dispatchEvent(Object.assign(new Event('datachannel'), { channel }));
  const encode = (width: number) => channel.dispatchEvent(Object.assign(new Event('message'), {
    data: JSON.stringify({ kind: 'stats', width, height: width * 9 / 16, fps: 120 }),
  }));
  encode(2560);
  pc.dispatchEvent(new Event('connectionstatechange'));
  await vi.advanceTimersByTimeAsync(0);
  return { session, client, events, encode, decoded: () => { decoded++; } };
}

afterEach(() => vi.useRealTimers());

it('uses the reported sender width and preserves user preferences through visibility and FPS changes', async () => {
  const { session, client, events, encode, decoded } = await monitor(new DesktopDecoderRecovery());
  await vi.advanceTimersByTimeAsync(2999);
  expect(events.connected).not.toHaveBeenCalled();
  expect(client.settings).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(client.settings).toHaveBeenCalledExactlyOnceWith(expect.any(String), { ...manual, quality: 'clear' });
  expect(session.preferredSettings).toEqual(manual);
  encode(1920); decoded();
  await vi.advanceTimersByTimeAsync(1000);
  expect(events.connected).toHaveBeenCalledOnce();
  await session.setBackground(true);
  expect(client.settings).toHaveBeenLastCalledWith(expect.any(String), { ...manual, quality: 'clear', fps: 1 });
  await session.setBackground(false);
  await session.settings({ ...manual, fps: 90 });
  expect(client.settings).toHaveBeenLastCalledWith(expect.any(String), { ...manual, quality: 'clear', fps: 90 });
  expect(session.preferredSettings).toEqual({ ...manual, fps: 90 });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(events.failed).not.toHaveBeenCalled();
  await session.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('only rebuilds a still-stalled peer once and reopens with compatible settings', async () => {
  const decoder = new DesktopDecoderRecovery();
  const first = await monitor(decoder);
  await vi.advanceTimersByTimeAsync(3000);
  first.encode(1920);
  await vi.advanceTimersByTimeAsync(4000);
  expect(first.events.failed).toHaveBeenCalledOnce();
  expect(first.client.close).toHaveBeenCalledOnce();
  await first.session.stop();
  const second = await monitor(decoder);
  expect(second.client.open).toHaveBeenCalledWith(expect.any(String),
    expect.objectContaining({ quality: 'clear', fps: 120 }));
  second.encode(1920);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(second.events.failed).not.toHaveBeenCalled();
  expect(second.client.settings).not.toHaveBeenCalled();
  await second.session.stop();
});

it('does not change a non-opted-in receiver or schedule work after closing', async () => {
  const { session, client } = await monitor();
  await vi.advanceTimersByTimeAsync(7000);
  expect(client.settings).not.toHaveBeenCalled();
  await session.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it('serializes a manual change behind a slow fallback and accepts media after a lost acknowledgement', async () => {
  const { session, events, client, decoded, encode } = await monitor(new DesktopDecoderRecovery());
  let reject!: () => void;
  client.settings.mockImplementationOnce(() => new Promise<void>((_, fail) => {
    reject = () => fail(new Error('lost acknowledgement'));
  }));
  await vi.advanceTimersByTimeAsync(3000);
  encode(1920);
  const requested = { ...manual, fps: 90 };
  const pending = session.settings(requested);
  await vi.advanceTimersByTimeAsync(5000);
  expect(client.settings).toHaveBeenCalledOnce();
  expect(events.failed).not.toHaveBeenCalled();
  reject();
  await pending;
  expect(client.settings).toHaveBeenLastCalledWith(expect.any(String), { ...requested, quality: 'clear' });
  expect(session.preferredSettings).toEqual(requested);
  decoded();
  await vi.advanceTimersByTimeAsync(5000);
  expect(events.connected).toHaveBeenCalledOnce();
  expect(events.failed).not.toHaveBeenCalled();
  await session.stop();
});

it('suppresses a background display and requires fresh reports after the viewer returns', async () => {
  const { session, client } = await monitor(new DesktopDecoderRecovery());
  await vi.advanceTimersByTimeAsync(2000);
  await session.setBackground(true);
  await vi.advanceTimersByTimeAsync(5000);
  expect(client.settings).toHaveBeenCalledExactlyOnceWith(expect.any(String), { ...manual, fps: 1 });
  await session.setBackground(false);
  await vi.advanceTimersByTimeAsync(3000);
  expect(client.settings).toHaveBeenLastCalledWith(expect.any(String), manual);
  await vi.advanceTimersByTimeAsync(1000);
  expect(client.settings).toHaveBeenLastCalledWith(expect.any(String), { ...manual, quality: 'clear' });
  await session.stop();
});
