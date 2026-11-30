import { opusCluster, opusInitialization } from './opusWebm';

const MAX_QUEUE_BYTES = 256 * 1024;

/** HTTP-safe audio decoding; the element has no network URL and only consumes client-provided Opus. */
export class MseAudio {
  private readonly audio = document.createElement('audio');
  private readonly source = new MediaSource();
  private readonly url = URL.createObjectURL(this.source);
  private buffer?: SourceBuffer;
  private capture?: MediaStream;
  private queue: Uint8Array[];
  private bytes = 0;
  private origin?: number;
  private stopped = false;

  constructor(channels: number, private readonly emit: (track: MediaStreamTrack) => void) {
    this.queue = [opusInitialization(channels)];
    this.bytes = this.queue[0].length;
    this.audio.muted = true; this.audio.autoplay = true; this.audio.src = this.url;
    this.audio.addEventListener('canplay', this.play);
    this.audio.addEventListener('error', this.close);
    window.addEventListener('pointerdown', this.play); window.addEventListener('keydown', this.play);
    this.source.addEventListener('sourceopen', () => {
      if (this.stopped) return;
      try {
        this.buffer = this.source.addSourceBuffer('audio/webm; codecs="opus"');
        this.buffer.addEventListener('updateend', this.append);
        this.buffer.addEventListener('error', this.close);
        this.append();
      } catch { this.close(); }
    }, { once: true });
  }

  receive(data: Uint8Array, timestamp: number) {
    if (this.stopped) return;
    this.origin ??= timestamp;
    const chunk = opusCluster(data, timestamp - this.origin);
    if (this.bytes + chunk.length > MAX_QUEUE_BYTES) { this.close(); return; }
    this.queue.push(chunk); this.bytes += chunk.length; this.append();
  }

  private append = () => {
    const buffer = this.buffer;
    if (!buffer || buffer.updating || this.stopped || this.source.readyState !== 'open') return;
    try {
      if (buffer.buffered.length) {
        const end = buffer.buffered.end(buffer.buffered.length - 1);
        if (end - this.audio.currentTime > 0.5) this.audio.currentTime = Math.max(0, end - 0.15);
        if (this.audio.currentTime - buffer.buffered.start(0) > 6) {
          buffer.remove(0, this.audio.currentTime - 3); return;
        }
      }
      const chunk = this.queue.shift();
      if (chunk) { this.bytes -= chunk.length; buffer.appendBuffer(chunk); }
    } catch { this.close(); }
  };

  private play = () => {
    void this.audio.play().then(() => {
      if (this.stopped || this.capture) return;
      const element = this.audio as HTMLAudioElement & { captureStream(): MediaStream };
      this.capture = element.captureStream();
      for (const track of this.capture.getAudioTracks()) this.emit(track);
    }).catch(() => { /* A user gesture resumes autoplay-restricted audio. */ });
  };

  close = () => {
    if (this.stopped) return;
    this.stopped = true;
    window.removeEventListener('pointerdown', this.play); window.removeEventListener('keydown', this.play);
    this.buffer?.removeEventListener('updateend', this.append); this.buffer?.removeEventListener('error', this.close);
    this.audio.removeEventListener('canplay', this.play); this.audio.removeEventListener('error', this.close);
    this.audio.pause(); this.audio.removeAttribute('src'); this.audio.load(); URL.revokeObjectURL(this.url);
    this.capture?.getTracks().forEach(track => track.stop()); this.queue = []; this.bytes = 0;
  };
}
