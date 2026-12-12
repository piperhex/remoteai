import { afterEach, expect, it, vi } from 'vitest';
import { NativeRtcConnection } from './connection';
import type { BinaryHeader, NativeRtcEvent } from './types';

const runtime = vi.hoisted(() => ({ hosted: false, audio: vi.fn(), invoke: vi.fn(), open: vi.fn() }));
vi.mock('../../../../shared/platform/localBackend', () => ({ get isHostedWebApp() { return runtime.hosted; } }));
vi.mock('../../../../shared/platform/hostedChannel', () => ({ openHostedChannel: runtime.open }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: runtime.invoke }));
vi.mock('./audio', () => ({ NativeRtcAudio: class {
  track = { kind: 'audio' };
  receive = runtime.audio;
  close() {}
} }));

function record(header: BinaryHeader) {
  const meta = new TextEncoder().encode(JSON.stringify(header));
  const bytes = new Uint8Array(meta.length + 9);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, meta.length);
  view.setUint32(4, 1);
  bytes.set(meta, 8);
  return bytes;
}

function mixedBatch() {
  const video = Array.from({ length: 30 }, (_, timestamp) => record({ kind: 'media', codec: 'video/vp8',
    track: 'v', keyframe: timestamp === 0, sampleRate: 90000, timestamp, channels: 0 }));
  const audio = record({ kind: 'media', codec: 'audio/opus', track: 'a', sampleRate: 48000,
    channels: 2, timestamp: 0, keyframe: true });
  return Uint8Array.from([...video, audio, record({ kind: 'data', key: 'controls' })].flatMap(bytes => [...bytes]));
}

function mockRuntime(hosted: boolean) {
  runtime.hosted = hosted;
  const events: NativeRtcEvent[] = [
    { kind: 'channel', channel: { key: 'controls', label: 'remote-desktop-controls' } },
    { kind: 'open', key: 'controls' }, { kind: 'binaryReady' },
  ];
  let batch = mixedBatch();
  runtime.invoke.mockImplementation(async (command: string) => {
    if (command === 'native_rtc_open') return 'peer';
    if (command === 'native_rtc_poll') return events.length ? events.splice(0) : new Promise(() => {});
    if (command === 'native_rtc_receive') {
      const bytes = batch;
      batch = new Uint8Array(0);
      return hosted ? btoa(String.fromCharCode(...bytes)) : bytes.buffer;
    }
    if (command === 'native_rtc_operation') return { 'native-receiver': { videoFramesAssembled: 30 } };
  });
  runtime.open.mockImplementation(async ({ onEvent }: { onEvent: (events: NativeRtcEvent[]) => void }) => {
    onEvent(events);
    return { result: 'peer', request: runtime.invoke, close: async () => {} };
  });
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each([false, true])('keeps audio and controls ahead of a stuck decoder, hosted=%s', async hosted => {
  mockRuntime(hosted);
  vi.stubGlobal('window', {});
  vi.stubGlobal('MediaStream', class { getTracks() { return []; } addTrack() {} });
  vi.stubGlobal('AudioDecoder', class {});
  vi.stubGlobal('EncodedVideoChunk', class {});
  const decode = vi.fn();
  vi.stubGlobal('VideoDecoder', class {
    static async isConfigSupported() { return { supported: true }; }
    state = 'configured';
    decodeQueueSize = 0;
    configure() {}
    decode() { this.decodeQueueSize++; decode(); }
    close() {}
  });
  const pc = new NativeRtcConnection({}, true);
  const control = vi.fn();
  pc.addEventListener('datachannel', event => {
    (event as RTCDataChannelEvent).channel.addEventListener('message', control);
  });
  try {
    await vi.waitFor(() => expect(control).toHaveBeenCalledOnce());
    expect(runtime.audio).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledTimes(4);
    expect(control.mock.invocationCallOrder[0]).toBeLessThan(decode.mock.invocationCallOrder[0]);
    expect(runtime.audio.mock.invocationCallOrder[0]).toBeLessThan(decode.mock.invocationCallOrder[0]);
    const stats = await pc.getStats();
    expect(stats.get('native-video')).toMatchObject({ videoFramesAssembled: 30, decoderQueue: 26, decoderResets: 0 });
    expect(stats.has('native-receiver')).toBe(false);
  } finally { pc.close(); }
});
