import { openHostedChannel, type HostedChannel } from '../../../../shared/platform/hostedChannel';
import { decodeBase64 } from '../remoteChat/hostedBytes';
import { HostedRtcEvents } from './hostedEvents';
import type { NativeRtcEvent } from './types';

/** A stream owns exactly one native RTC peer; peer IDs supplied by the view are never authorization. */
export class HostedRtcTransport {
  private opened?: Promise<HostedChannel<string>>;
  private closed = false;
  private readonly events = new HostedRtcEvents();
  constructor(private readonly failed: () => void) {}

  async invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    if (command === 'native_rtc_open') {
      if (this.opened || this.closed) throw new Error('PATH_UNAVAILABLE');
      this.opened = openHostedChannel<string, NativeRtcEvent[]>({ command, args: { ...args, eventStream: true },
        onEvent: events => {
          try { this.events.push(events); } catch { this.fail(); }
        },
        onState: state => {
          if (state === 'closed') this.fail();
        } });
      const channel = await this.opened;
      if (this.closed) await channel.close();
      return channel.result as T;
    }
    if (command === 'native_rtc_close') {
      this.closed = true;
      this.events.close();
      await (await this.opened)?.close();
      return undefined as T;
    }
    if (!this.opened || this.closed) throw new Error('PATH_UNAVAILABLE');
    if (command === 'native_rtc_poll') {
      await this.opened;
      return await this.events.poll() as T;
    }
    const result = await (await this.opened).request<T>(command, args);
    return command === 'native_rtc_receive' ? decodeBase64(result as string) as T : result;
  }

  send(key: string, data: Uint8Array, text: boolean) {
    return this.invoke<void>('native_rtc_send', { key, text, data: Array.from(data) });
  }

  private fail() {
    if (this.closed) return;
    void this.invoke('native_rtc_close').catch(() => {});
    this.failed();
  }
}
