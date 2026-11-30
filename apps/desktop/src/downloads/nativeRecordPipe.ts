import { BULK_LIMITS, BulkError } from '../../../../shared/remote-chat/bulkLimits';
import { downloadBytes } from './nativeApi';

/** Batch opaque transport frames without inspecting or processing file content in the WebView. */
export class NativeRecordPipe {
  private pending: Uint8Array[] = [];
  private queued = 0;
  private draining?: Promise<void>;
  private stopped = false;
  constructor(private readonly options: {
    id: string; receipt: (value: { complete: boolean; received: number }) => void; failed: (error: unknown) => void;
  }) {}
  record = (bytes: Uint8Array) => {
    if (this.stopped) return;
    if (this.queued + bytes.length > BULK_LIMITS.peerRequestBytes + BULK_LIMITS.transportHighBytes) {
      this.stopped = true; this.options.failed(new BulkError('RESOURCE_LIMIT')); return;
    }
    this.pending.push(bytes); this.queued += bytes.length;
    this.schedule();
  };
  private schedule() {
    this.draining ??= Promise.resolve().then(() => this.drain()).catch(error => {
      this.stopped = true; this.options.failed(error);
    }).finally(() => {
      this.draining = undefined;
      if (this.pending.length && !this.stopped) this.schedule();
    });
  }
  private async drain() {
    while (this.pending.length && !this.stopped) {
      const frames: Uint8Array[] = [];
      let length = 0;
      while (this.pending.length && length + this.pending[0].length <= BULK_LIMITS.transportHighBytes) {
        const frame = this.pending.shift()!; frames.push(frame); length += frame.length;
      }
      if (!length) throw new BulkError('INVALID_RECORD');
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const frame of frames) { bytes.set(frame, offset); offset += frame.length; }
      const receipt = await downloadBytes(this.options.id, bytes.buffer);
      this.queued -= length;
      if (!this.stopped) this.options.receipt(receipt);
    }
  }
  async close() { this.stopped = true; await this.draining; this.pending = []; }
}
