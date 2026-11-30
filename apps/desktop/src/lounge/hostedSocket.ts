import type { ChatSocket } from '../../../../shared/remote-chat/client/socket';
import type { GuiCloudIdentity } from '../../../../shared/conversation/remote/types';
import { MAX_FRAME_BYTES } from '../../../../shared/lounge/types';
import { openHostedChannel, type HostedChannel } from '../../../../shared/platform/hostedChannel';
import { encodeBase64, decodeBase64 } from '../remoteChat/hostedBytes';

const CHUNK_BYTES = 256 * 1024;
const MAX_QUEUE_BYTES = 8 * 1024 * 1024;
const MAX_QUEUE_MESSAGES = 64;
const ASSEMBLY_TIMEOUT_MS = 20_000;
type Endpoint = 'messages' | 'transfers';
type Event = { type: 'ready' } | { type: 'chunk'; offset: number; total: number; data: string };

/** The host derives the fixed endpoint from its signed-in identity; no URL crosses this transport. */
export class HostedLoungeSocket implements ChatSocket {
  readyState = 0;
  bufferedAmount = 0;
  readonly bulkAvailable = false;
  onopen: ChatSocket['onopen'] = null;
  onmessage: ChatSocket['onmessage'] = null;
  onclose: ChatSocket['onclose'] = null;
  onerror: ChatSocket['onerror'] = null;
  private readonly channel: Promise<HostedChannel<null>>;
  private outgoing = Promise.resolve();
  private queued = 0;
  private incoming?: { bytes: Uint8Array; offset: number; timer: ReturnType<typeof setTimeout> };

  constructor(identity: GuiCloudIdentity, endpoint: Endpoint) {
    this.channel = openHostedChannel<null, Event>({ command: 'hosted_lounge_open', args: { identity, endpoint },
      onEvent: event => this.receive(event),
      onState: state => { if (state === 'closed') this.finish(); },
    });
    void this.channel.catch(() => this.finish());
  }

  send(data: string) {
    if (this.readyState !== 1 || data.length > MAX_FRAME_BYTES) throw new Error('client.lounge.sendFailed');
    const bytes = new TextEncoder().encode(data);
    if (bytes.length > MAX_FRAME_BYTES || this.bufferedAmount + bytes.length > MAX_QUEUE_BYTES
      || this.queued >= MAX_QUEUE_MESSAGES) throw new Error('client.lounge.sendFailed');
    this.bufferedAmount += bytes.length; this.queued++;
    this.outgoing = this.outgoing.then(async () => {
      const channel = await this.channel;
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        if (this.readyState !== 1) return;
        await channel.request('hosted_lounge_send', { offset, total: bytes.length,
          data: encodeBase64(bytes.subarray(offset, offset + CHUNK_BYTES)) });
      }
    }).catch(() => this.finish()).finally(() => { this.bufferedAmount -= bytes.length; this.queued--; });
  }

  private receive(event: Event) {
    if (this.readyState === 3) return;
    if (event.type === 'ready') {
      if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); }
      return;
    }
    try {
      if (!Number.isSafeInteger(event.total) || event.total < 1 || event.total > MAX_FRAME_BYTES
        || !Number.isSafeInteger(event.offset) || event.data.length > Math.ceil(CHUNK_BYTES / 3) * 4) {
        throw new Error('invalid-frame');
      }
      if (!this.incoming && event.offset === 0) this.incoming = { bytes: new Uint8Array(event.total), offset: 0,
        timer: setTimeout(() => this.finish(), ASSEMBLY_TIMEOUT_MS) };
      const input = this.incoming;
      const bytes = new Uint8Array(decodeBase64(event.data));
      if (!input || input.bytes.length !== event.total || input.offset !== event.offset || !bytes.length
        || bytes.length > CHUNK_BYTES || event.offset + bytes.length > event.total) throw new Error('invalid-frame');
      input.bytes.set(bytes, event.offset); input.offset += bytes.length;
      if (input.offset === input.bytes.length) {
        clearTimeout(input.timer); this.incoming = undefined;
        this.onmessage?.({ data: new TextDecoder('utf-8', { fatal: true }).decode(input.bytes) });
      }
    } catch { this.finish(); }
  }

  private finish() {
    if (this.readyState === 3) return;
    this.close(); this.onclose?.({ code: 1006 });
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    clearTimeout(this.incoming?.timer); this.incoming = undefined;
    void this.channel?.then(channel => channel.close()).catch(() => {
      // The bounded stream lease closes the host socket when the client is unreachable.
    });
  }
}
