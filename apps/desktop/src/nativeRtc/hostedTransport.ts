import { openHostedChannel, type HostedChannel } from '../../../../shared/platform/hostedChannel';
import { decodeBase64 } from '../remoteChat/hostedBytes';

/** A stream owns exactly one native RTC peer; peer IDs supplied by the view are never authorization. */
export class HostedRtcTransport {
  private opened?: Promise<HostedChannel<string>>;
  private closed = false;
  constructor(private readonly failed: () => void) {}

  async invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    if (command === 'native_rtc_open') {
      if (this.opened || this.closed) throw new Error('PATH_UNAVAILABLE');
      this.opened = openHostedChannel<string, never>({ command, args, onEvent: () => {},
        onState: state => { if (state === 'closed' && !this.closed) this.failed(); } });
      const channel = await this.opened;
      if (this.closed) await channel.close();
      return channel.result as T;
    }
    if (command === 'native_rtc_close') {
      this.closed = true;
      await (await this.opened)?.close();
      return undefined as T;
    }
    if (!this.opened || this.closed) throw new Error('PATH_UNAVAILABLE');
    const result = await (await this.opened).request<T>(command, args);
    return command === 'native_rtc_receive' ? decodeBase64(result as string) as T : result;
  }

  send(key: string, data: Uint8Array, text: boolean) {
    return this.invoke<void>('native_rtc_send', { key, text, data: Array.from(data) });
  }
}
