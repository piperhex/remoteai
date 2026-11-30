import type { NativeRtcEvent } from './types';

const MAX_EVENTS = 128;
const MAX_BYTES = 2 * 1024 * 1024;

/** Adapts pushed RTC events to the same single-reader contract used by native IPC. */
export class HostedRtcEvents {
  private events: NativeRtcEvent[] = [];
  private bytes = 0;
  private stopped = false;
  private reader?: (events: NativeRtcEvent[]) => void;

  push(events: NativeRtcEvent[]) {
    if (this.stopped || !events.length) return;
    const bytes = new TextEncoder().encode(JSON.stringify(events)).byteLength;
    if (events.length + this.events.length > MAX_EVENTS || this.bytes + bytes > MAX_BYTES) {
      throw new Error('RESOURCE_LIMIT');
    }
    if (this.reader) {
      const reader = this.reader;
      this.reader = undefined;
      reader(events);
    } else {
      this.events.push(...events);
      this.bytes += bytes;
    }
  }

  poll(): Promise<NativeRtcEvent[]> {
    if (this.reader) return Promise.reject(new Error('PATH_UNAVAILABLE'));
    if (this.stopped) return Promise.resolve([{ kind: 'closed' }]);
    if (this.events.length) {
      const events = this.events;
      this.events = []; this.bytes = 0;
      return Promise.resolve(events);
    }
    return new Promise(resolve => { this.reader = resolve; });
  }

  close() {
    this.stopped = true;
    this.events = []; this.bytes = 0;
    this.reader?.([{ kind: 'closed' }]);
    this.reader = undefined;
  }
}
