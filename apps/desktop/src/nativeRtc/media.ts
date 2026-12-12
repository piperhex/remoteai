import { NativeVideoOutput } from './videoOutput';
import { NativeRtcAudio } from './audio';
import type { BinaryHeader } from './types';
import { selectH264Playback, videoCodec, type H264Playback } from './videoCodec';
import { DesktopVideoDecoder } from './videoDecoder';
import { MseVideo } from './mseVideo';
import { MseAudio } from './mseAudio';
import { desktopPresentationStats, desktopVideoInput } from '../../../../shared/remote-desktop/presentation';

type MediaHeader = Extract<BinaryHeader, { kind: 'media' }>;

/** Only compressed presentation frames cross IPC. No ICE, DTLS, SCTP or RTP runs in this view. */
export class NativeRtcMedia {
  readonly stream = new MediaStream();
  private readonly output: NativeVideoOutput;
  private audio?: NativeRtcAudio;
  private fallback?: MseVideo;
  private audioFallback?: MseAudio;
  private readonly video: DesktopVideoDecoder;
  private fallbackCodec = '';
  private bytes = 0;
  private lastFallbackRequest = -Infinity;
  private stopped = false;

  static async create(emit: (track: MediaStreamTrack) => void, requestKeyframe: () => void) {
    return new NativeRtcMedia(emit, requestKeyframe, await selectH264Playback());
  }

  private constructor(private readonly emit: (track: MediaStreamTrack) => void,
    private readonly requestKeyframe: () => void, private readonly h264Playback: H264Playback) {
    this.output = new NativeVideoOutput(this.stream, emit);
    this.video = new DesktopVideoDecoder(h264Playback, (frame, dimensions) => this.output.render(frame, dimensions),
      requestKeyframe);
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
    desktopVideoInput(this.stream);
    if (this.h264Playback === 'media-source' && header.codec.toLowerCase() === 'video/h264') {
      if (header.keyframe) this.fallbackCodec = videoCodec(header.codec, data);
      this.fallback ??= new MseVideo(this.stream, this.emit, () => {
        const now = performance.now();
        if (now - this.lastFallbackRequest < 500) return;
        this.lastFallbackRequest = now;
        this.requestKeyframe();
      });
      this.fallback.receive(data, header.timestamp, header.keyframe);
      return;
    }
    this.video.receive(header, data);
  }

  stats() {
    return { id: 'native-video', type: 'inbound-rtp' as const, kind: 'video', timestamp: performance.now(),
      framesDecoded: this.fallback?.framesDecoded ?? this.video.framesDecoded, bytesReceived: this.bytes,
      ...this.video.stats(), ...desktopPresentationStats(this.stream),
      outputDrops: this.output.dropped, outputWrites: this.output.written,
      frameWidth: this.fallback?.width ?? this.output.width,
      frameHeight: this.fallback?.height ?? this.output.height, codecId: 'native-video-codec' };
  }

  codecStats() {
    const codec = this.fallbackCodec || this.video.codec;
    return { id: 'native-video-codec', type: 'codec' as const, timestamp: performance.now(),
      mimeType: !codec ? '' : codec.startsWith('hev') ? 'video/H265'
        : codec === 'vp8' ? 'video/VP8' : 'video/H264' };
  }

  close() {
    this.stopped = true;
    this.video.close();
    this.output.close(); this.fallback?.close(); this.audio?.close(); this.audioFallback?.close();
    this.stream.getTracks().forEach(track => track.stop());
  }
}
