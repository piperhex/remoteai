const H264_BASELINE = 'avc1.42e01f';
const HEVC = 'hev1.1.6.L153.B0';
export type H264Playback = 'prefer-hardware' | 'no-preference' | 'media-source';

/** Recover decoder configuration from the authenticated RTP bitstream's parameter sets. */
export function videoCodec(mime: string, bytes: Uint8Array) {
  if (mime.toLowerCase() === 'video/vp8') return 'vp8';
  if (mime.toLowerCase() === 'video/h265') return HEVC;
  for (let offset = 0; offset + 7 < bytes.length; offset += 1) {
    if (bytes[offset] !== 0 || bytes[offset + 1] !== 0 || bytes[offset + 2] !== 1
      || (bytes[offset + 3] & 31) !== 7) continue;
    return `avc1.${Array.from(bytes.slice(offset + 4, offset + 7), value => value.toString(16).padStart(2, '0')).join('')}`;
  }
  return H264_BASELINE;
}

async function supportsDecoder(codec: string, hardwareAcceleration: HardwareAcceleration) {
  if (typeof VideoDecoder === 'undefined') return false;
  try {
    return (await VideoDecoder.isConfigSupported({ codec, hardwareAcceleration, optimizeForLatency: true }))
      .supported === true;
  } catch { return false; }
}

export async function selectH264Playback(): Promise<H264Playback> {
  if (await supportsDecoder(H264_BASELINE, 'prefer-hardware')) return 'prefer-hardware';
  if (await supportsDecoder(H264_BASELINE, 'no-preference')) return 'no-preference';
  if (typeof MediaSource !== 'undefined' && MediaSource.isTypeSupported(`video/mp4; codecs="${H264_BASELINE}"`)) {
    return 'media-source';
  }
  throw new DOMException(
    'client.remoteDesktop.screenSharingIsUnavailableUpdateTheAppOnBothDevices', 'NotSupportedError',
  );
}

export async function nativeVideoCodecs(): Promise<('h264' | 'h265')[]> {
  await selectH264Playback();
  return await supportsDecoder(HEVC, 'prefer-hardware') ? ['h265', 'h264'] : ['h264'];
}
