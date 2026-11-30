import { fragment, initialization } from './h264Mp4';
import { nalUnits } from './h264';
import { videoCodec } from './videoCodec';

const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const RETAIN_SECONDS = 3;
const LIVE_LATENCY_SECONDS = 0.12;

/** HTTP browsers can decode H.264 with MediaSource even when WebCodecs is unavailable. */
export class MseVideo {
  width = 0;
  height = 0;
  framesDecoded = 0;
  private readonly video = document.createElement('video');
  private readonly canvas = document.createElement('canvas');
  private readonly context = this.canvas.getContext('2d', { alpha: false });
  private source?: MediaSource;
  private buffer?: SourceBuffer;
  private url?: string;
  private track?: CanvasCaptureMediaStreamTrack;
  private callback?: number;
  private queue: Uint8Array[] = [];
  private queued = 0;
  private sequence = 0;
  private origin = 0;
  private config = '';
  private stopped = false;

  constructor(private readonly stream: MediaStream, private readonly emit: (track: MediaStreamTrack) => void,
    private readonly keyframe: () => void) {
    this.video.muted = true; this.video.autoplay = true; this.video.playsInline = true;
    this.video.addEventListener('error', this.failed);
    this.video.addEventListener('canplay', this.play);
    this.observe();
  }

  receive(bytes: Uint8Array, timestamp: number, keyframe: boolean) {
    if (this.stopped) return;
    if (keyframe) {
      const nals = nalUnits(bytes);
      const sps = nals.find(nal => (nal[0] & 31) === 7), pps = nals.find(nal => (nal[0] & 31) === 8);
      if (sps && pps) {
        const config = `${Array.from(sps)}:${Array.from(pps)}`;
        if (config !== this.config) this.initialize(sps, pps, timestamp, config);
      }
    }
    if (!this.source) { this.keyframe(); return; }
    const data = fragment({ bytes, timestamp: timestamp - this.origin, keyframe, sequence: ++this.sequence });
    if (this.queued + data.length > MAX_QUEUED_BYTES) { this.failed(); return; }
    this.queue.push(data); this.queued += data.length; this.append();
  }

  private initialize(sps: Uint8Array, pps: Uint8Array, timestamp: number, config: string) {
    this.reset(); this.config = config; this.origin = timestamp;
    const source = new MediaSource(); this.source = source;
    this.url = URL.createObjectURL(source); this.video.src = this.url;
    const init = initialization(sps, pps); this.queue.push(init); this.queued = init.length;
    source.addEventListener('sourceopen', () => {
      if (this.stopped || this.source !== source) return;
      try {
        const codec = videoCodec('video/H264', new Uint8Array([0, 0, 1, ...sps]));
        this.buffer = source.addSourceBuffer(`video/mp4; codecs="${codec}"`);
        this.buffer.addEventListener('updateend', this.append);
        this.buffer.addEventListener('error', this.failed);
        this.append();
      } catch { this.failed(); }
    }, { once: true });
  }

  private append = () => {
    const buffer = this.buffer;
    if (this.stopped || !buffer || buffer.updating || this.source?.readyState !== 'open') return;
    try {
      if (buffer.buffered.length) {
        const end = buffer.buffered.end(buffer.buffered.length - 1);
        if (end - this.video.currentTime > LIVE_LATENCY_SECONDS * 3) {
          this.video.currentTime = Math.max(buffer.buffered.start(0), end - LIVE_LATENCY_SECONDS);
        }
        if (this.video.currentTime - buffer.buffered.start(0) > RETAIN_SECONDS * 2) {
          buffer.remove(0, this.video.currentTime - RETAIN_SECONDS); return;
        }
      }
      const next = this.queue.shift();
      if (next) { this.queued -= next.length; buffer.appendBuffer(next); }
    } catch { this.failed(); }
  };

  private play = () => { void this.video.play().catch(() => { /* A subsequent canplay retries after source setup. */ }); };

  private observe() {
    this.callback = this.video.requestVideoFrameCallback(() => {
      if (this.stopped) return;
      this.draw(); this.observe();
    });
  }

  private draw() {
    if (!this.context || !this.video.videoWidth || !this.video.videoHeight) return;
    this.width = this.video.videoWidth; this.height = this.video.videoHeight;
    if (this.canvas.width !== this.width) this.canvas.width = this.width;
    if (this.canvas.height !== this.height) this.canvas.height = this.height;
    this.context.drawImage(this.video, 0, 0);
    this.track ??= this.canvas.captureStream(0).getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
    if (!this.stream.getTrackById(this.track.id)) { this.stream.addTrack(this.track); this.emit(this.track); }
    this.framesDecoded++; this.track.requestFrame();
  }

  private failed = () => { if (!this.stopped) { this.reset(); this.keyframe(); } };
  private reset() {
    this.buffer?.removeEventListener('updateend', this.append);
    this.buffer?.removeEventListener('error', this.failed);
    this.buffer = undefined; this.source = undefined; this.config = ''; this.sequence = 0;
    this.queue = []; this.queued = 0;
    this.video.pause(); this.video.removeAttribute('src'); this.video.load();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = undefined;
  }

  close() {
    this.stopped = true;
    if (this.callback !== undefined) this.video.cancelVideoFrameCallback(this.callback);
    this.video.removeEventListener('error', this.failed); this.video.removeEventListener('canplay', this.play);
    this.reset(); this.track?.stop();
  }
}
