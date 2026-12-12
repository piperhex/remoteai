import { afterEach, expect, it, vi } from 'vitest';
import { NativeRtcMedia } from './media';
import { nativeVideoCodecs, selectH264Playback } from './videoCodec';

afterEach(() => vi.unstubAllGlobals());

it('allows a default H.264 decoder when the hardware probe fails', async () => {
  vi.stubGlobal('VideoDecoder', { isConfigSupported: async (config: VideoDecoderConfig) => {
    if (config.hardwareAcceleration === 'prefer-hardware') throw new Error('Decoder unavailable');
    return { supported: config.codec.startsWith('avc1') };
  } });
  expect(await selectH264Playback()).toBe('no-preference');
  expect(await nativeVideoCodecs()).toEqual(['h264']);
});

it('uses MediaSource for H.264 even when WebCodecs exists and rejects that codec', async () => {
  vi.stubGlobal('VideoDecoder', { isConfigSupported: async () => ({ supported: false }) });
  vi.stubGlobal('MediaSource', { isTypeSupported: (mime: string) => mime === 'video/mp4; codecs="avc1.42e01f"' });
  expect(await selectH264Playback()).toBe('media-source');
  expect(await nativeVideoCodecs()).toEqual(['h264']);
});

it('configures the incoming H.264 keyframe with the supported acceleration mode', async () => {
  const configure = vi.fn();
  vi.stubGlobal('window', {});
  vi.stubGlobal('MediaStream', class { getTracks() { return []; } });
  vi.stubGlobal('EncodedVideoChunk', class {});
  vi.stubGlobal('VideoDecoder', class {
    static async isConfigSupported(config: VideoDecoderConfig) {
      return { supported: config.hardwareAcceleration === 'no-preference' };
    }
    configure = configure;
    state = 'configured';
    decode() {}
    close() {}
  });
  const media = await NativeRtcMedia.create(vi.fn(), vi.fn());
  try {
    media.receive({ kind: 'media', track: 'v', codec: 'video/H264', sampleRate: 90000, channels: 0,
      keyframe: true, timestamp: 1000 }, Uint8Array.of(0, 0, 1, 0x67, 0x42, 0xe0, 0x1f, 0x80));
    await Promise.resolve();
    expect(configure).toHaveBeenCalledWith(expect.objectContaining({
      codec: 'avc1.42e01f', hardwareAcceleration: 'no-preference',
    }));
  } finally { media.close(); }
});

it('reports unsupported playback before sending an empty offer, then probes again on reconnect', async () => {
  vi.stubGlobal('MediaSource', undefined);
  const isConfigSupported = vi.fn().mockResolvedValue({ supported: false });
  vi.stubGlobal('VideoDecoder', { isConfigSupported });
  await expect(nativeVideoCodecs()).rejects.toMatchObject({ name: 'NotSupportedError' });
  isConfigSupported.mockResolvedValue({ supported: true });
  expect(await selectH264Playback()).toBe('prefer-hardware');
  expect(await nativeVideoCodecs()).toEqual(['h265', 'h264']);
});
