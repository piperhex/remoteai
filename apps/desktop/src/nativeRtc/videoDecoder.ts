import { hevcDimensions, type HevcDimensions } from './hevcDimensions';
import { videoCodec, type H264Playback } from './videoCodec';
import type { BinaryHeader } from './types';

type Header = Extract<BinaryHeader, { kind: 'media' }>;
type Pending = { header: Header; data: Uint8Array; arrival: number };
type Render = (frame: VideoFrame, dimensions?: HevcDimensions) => void;

const DECODE_WINDOW = 4;
const MAX_IN_FLIGHT = 12;
const MAX_PENDING = 48;
const MAX_BYTES = 8 * 1024 * 1024;
const QUEUE_LIMIT_MS = 180;
const OUTPUT_TIMEOUT_MS = 400;

/** Keep compressed references intact across IPC bursts. Only abandon a chain when it stops making progress. */
export class DesktopVideoDecoder {
  codec = '';
  framesDecoded = 0;
  private decoder?: VideoDecoder;
  private dimensions?: HevcDimensions;
  private pending: Pending[] = [];
  private bytes = 0;
  private scheduled = false;
  private timer?: ReturnType<typeof setTimeout>;
  private lastProgress = 0;
  private inFlight = 0;
  private closed = false;
  private resets = 0;
  private dropped = 0;
  private waitStart?: number;
  private waitMs = 0;
  private peak = 0;
  private maxAge = 0;

  constructor(private readonly playback: H264Playback, private readonly render: Render,
    private readonly request: () => void) {}

  receive(header: Header, data: Uint8Array) {
    if (this.closed) return;
    if (this.waitStart !== undefined && !header.keyframe && !this.pending.length) {
      this.dropped++;
      return;
    }
    // A view into a mixed IPC batch would retain all its other records while we wait.
    const bytes = data.byteLength === data.buffer.byteLength ? data : data.slice();
    this.pending.push({ header, data: bytes, arrival: performance.now() });
    this.bytes += bytes.length;
    this.peak = Math.max(this.peak, this.pending.length);
    if (this.pending.length > MAX_PENDING || this.bytes > MAX_BYTES) this.recover();
    this.schedule();
  }

  private readonly schedule = () => {
    if (this.closed || this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.closed) this.drain();
    });
  };

  private drain() {
    const now = performance.now();
    const age = this.pending.length ? now - this.pending[0].arrival : 0;
    this.maxAge = Math.max(this.maxAge, age);
    if (age >= QUEUE_LIMIT_MS || (this.inFlight && now - this.lastProgress >= OUTPUT_TIMEOUT_MS)) {
      this.recover();
    }
    while (this.pending.length && this.inFlight < MAX_IN_FLIGHT
      && (this.decoder?.decodeQueueSize ?? 0) < DECODE_WINDOW) {
      const { header, data } = this.pending.shift()!;
      this.bytes -= data.length;
      try {
        if (header.keyframe) this.configure(header, data);
        if (!this.decoder || this.decoder.state !== 'configured') {
          this.dropped++;
          this.waitForKey();
          continue;
        }
        this.decoder.decode(new EncodedVideoChunk({ type: header.keyframe ? 'key' : 'delta',
          timestamp: header.timestamp, data }));
        if (!this.inFlight) this.lastProgress = performance.now();
        this.inFlight++;
      } catch {
        this.dropped++;
        this.recover();
      }
    }
    this.armWatchdog();
  }

  private armWatchdog() {
    if (!this.inFlight && !this.pending.length) return;
    if (this.timer !== undefined && !this.pending.length) return;
    clearTimeout(this.timer);
    const deadline = this.pending.length ? this.pending[0].arrival + QUEUE_LIMIT_MS
      : this.lastProgress + OUTPUT_TIMEOUT_MS;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.closed) this.drain();
    }, Math.max(1, deadline - performance.now()));
  }

  private configure(header: Header, data: Uint8Array) {
    const codec = videoCodec(header.codec, data);
    const dimensions = codec.startsWith('hev') ? hevcDimensions(data) ?? this.dimensions : undefined;
    this.waitMs += this.waiting(performance.now());
    this.waitStart = undefined;
    if (this.decoder?.state === 'configured' && codec === this.codec
      && JSON.stringify(dimensions) === JSON.stringify(this.dimensions)) return;
    this.retire();
    this.codec = codec;
    this.dimensions = dimensions;
    const decoder: VideoDecoder = new VideoDecoder({
      output: frame => {
        if (this.closed || this.decoder !== decoder) { frame.close(); return; }
        this.inFlight = Math.max(0, this.inFlight - 1);
        this.lastProgress = performance.now();
        this.framesDecoded++;
        this.render(frame, dimensions);
        if (this.pending.length) this.schedule();
      },
      error: () => {
        if (this.decoder !== decoder || this.closed) return;
        this.recover();
        this.schedule();
      },
    });
    this.decoder = decoder;
    decoder.ondequeue = this.schedule;
    const hardwareAcceleration = codec.startsWith('avc1') && this.playback === 'no-preference'
      ? 'no-preference' : 'prefer-hardware';
    decoder.configure({ codec, hardwareAcceleration, optimizeForLatency: true,
      ...(dimensions ? { codedWidth: dimensions.codedWidth, codedHeight: dimensions.codedHeight } : {}) });
  }

  private retire() {
    const decoder = this.decoder;
    this.decoder = undefined;
    if (decoder) {
      decoder.ondequeue = null;
      if (decoder.state !== 'closed') decoder.close();
    }
    this.dropped += this.inFlight;
    this.inFlight = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private recover() {
    if (this.decoder) this.resets++;
    this.retire();
    const key = this.pending.map(frame => frame.header.keyframe).lastIndexOf(true);
    this.dropped += key < 0 ? this.pending.length : key;
    this.pending = key < 0 ? [] : this.pending.slice(key);
    this.bytes = this.pending.reduce((total, frame) => total + frame.data.length, 0);
    if (this.pending.length > MAX_PENDING || this.bytes > MAX_BYTES) {
      this.dropped += this.pending.length;
      this.pending = [];
      this.bytes = 0;
    }
    if (!this.pending.length) this.waitForKey();
  }

  private waitForKey() {
    if (this.waitStart !== undefined) return;
    this.waitStart = performance.now();
    this.request();
  }

  private waiting(now: number) {
    return this.waitStart === undefined ? 0 : now - this.waitStart;
  }

  stats() {
    const now = performance.now();
    return {
      decoderResets: this.resets, decoderDrops: this.dropped, decoderInFlight: this.inFlight,
      decoderQueue: this.pending.length, decoderQueuePeak: this.peak, decoderQueueMaxMs: this.maxAge,
      decoderQueueAgeMs: this.pending.length ? now - this.pending[0].arrival : 0,
      waitingForKeyframe: this.waitStart !== undefined, keyframeWaitMs: this.waitMs + this.waiting(now),
    };
  }

  close() {
    this.closed = true;
    this.retire();
    this.pending = [];
    this.bytes = 0;
  }
}
