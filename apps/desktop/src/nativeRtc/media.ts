import { NativeVideoOutput } from './videoOutput';
import { NativeRtcAudio } from './audio';
import type { BinaryHeader } from './types';
import { selectH264Playback, videoCodec, type H264Playback } from './videoCodec';
import { hevcDimensions, type HevcDimensions } from './hevcDimensions';
import { MseVideo } from './mseVideo';
import { MseAudio } from './mseAudio';

type MediaHeader = Extract<BinaryHeader, { kind: 'media' }>;
const MAX_DECODE_QUEUE = 3;

/** Only compressed presentation frames cross IPC. No ICE, DTLS, SCTP or RTP runs in this view. */
export class NativeRtcMedia {
  readonly stream = new MediaStream();
  private readonly output: NativeVideoOutput;
  private audio?: NativeRtcAudio;
  private fallback?: MseVideo;
  private audioFallback?: MseAudio;
  private decoder?: VideoDecoder;
  private codec = '';
  private dimensions?: HevcDimensions;
  private awaitingKeyframe = true;
  private bytes = 0;
  private framesDecoded = 0;
  private lastRequest = 0;
  private stopped = false;

  static async create(emit: (track: MediaStreamTrack) => void, requestKeyframe: () => void) {
    return new NativeRtcMedia(emit, requestKeyframe, await selectH264Playback());
  }

  private constructor(private readonly emit: (track: MediaStreamTrack) => void,
    private readonly requestKeyframe: () => void, private readonly h264Playback: H264Playback) {
    this.output = new NativeVideoOutput(this.stream, emit);
  }

  receive(header: MediaHeader, data: Uint8Array) {
    if (this.stopped) return;
    if (header.codec.toLowerCase() === 'audio/opus') {
      if (!('AudioDecoder' in globalThis)) {
        this.audioFallback ??= new MseAudio(header.channels || 2, track => {
          this.stream.addTrack(track); this.emit(track);
        });
        this.audioFallback.receive(data, header.timestamp); return;
      }
      if (!this.audio) {
        this.audio = new NativeRtcAudio(header.sampleRate, header.channels || 2);
        this.stream.addTrack(this.audio.track); this.emit(this.audio.track);
      }
      this.audio.receive(data, header.timestamp); return;
    }
    this.bytes += data.length;
    if (this.h264Playback === 'media-source' && header.codec.toLowerCase() === 'video/h264') {
      if (header.keyframe) this.codec = videoCodec(header.codec, data);
      this.fallback ??= new MseVideo(this.stream, this.emit, () => this.request());
      this.fallback.receive(data, header.timestamp, header.keyframe);
      return;
    }
    if (!this.decoder || this.decoder.state === 'closed' || this.decoder.decodeQueueSize > MAX_DECODE_QUEUE) this.reset();
    if (this.awaitingKeyframe && !header.keyframe) { this.request(); return; }
    if (header.keyframe) {
      const codec = videoCodec(header.codec, data);
      const dimensions = codec.startsWith('hev') ? hevcDimensions(data) ?? this.dimensions : undefined;
      if (codec !== this.codec || this.decoder?.state !== 'configured'
        || JSON.stringify(dimensions) !== JSON.stringify(this.dimensions)) this.configure(codec, dimensions);
      this.awaitingKeyframe = false;
    }
    this.decoder?.decode(new EncodedVideoChunk({ type: header.keyframe ? 'key' : 'delta',
      timestamp: header.timestamp, data }));
  }

  private configure(codec: string, dimensions?: HevcDimensions) {
    this.codec = codec;
    this.dimensions = dimensions;
    this.decoder ??= new VideoDecoder({ output: frame => {
      this.framesDecoded++; this.output.render(frame, this.dimensions);
    }, error: error => {
      console.error('Native RTC video decode failed', this.codec, error); this.reset();
    } });
    const hardwareAcceleration = codec.startsWith('avc1') && this.h264Playback === 'no-preference'
      ? 'no-preference' : 'prefer-hardware';
    this.decoder.configure({ codec, hardwareAcceleration, optimizeForLatency: true,
      ...(dimensions ? { codedWidth: dimensions.codedWidth, codedHeight: dimensions.codedHeight } : {}) });
  }

  private request() {
    if (performance.now() - this.lastRequest < 500) return;
    this.lastRequest = performance.now(); this.requestKeyframe();
  }

  private reset() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = undefined; this.awaitingKeyframe = true; this.request();
  }

  stats() {
    return { id: 'native-video', type: 'inbound-rtp' as const, kind: 'video', timestamp: performance.now(),
      framesDecoded: this.fallback?.framesDecoded ?? this.framesDecoded, bytesReceived: this.bytes,
      frameWidth: this.fallback?.width ?? this.output.width,
      frameHeight: this.fallback?.height ?? this.output.height, codecId: 'native-video-codec' };
  }

  codecStats() {
    return { id: 'native-video-codec', type: 'codec' as const, timestamp: performance.now(),
      mimeType: !this.codec ? '' : this.codec.startsWith('hev') ? 'video/H265'
        : this.codec === 'vp8' ? 'video/VP8' : 'video/H264' };
  }

  close() {
    this.stopped = true;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.output.close(); this.fallback?.close(); this.audio?.close(); this.audioFallback?.close();
    this.stream.getTracks().forEach(track => track.stop());
  }
}
