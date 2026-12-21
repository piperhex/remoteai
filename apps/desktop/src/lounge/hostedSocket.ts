import type { ChatSocket } from '../../../../shared/remote-chat/client/socket';
import type { GuiCloudIdentity } from '../../../../shared/conversation/remote/types';
import { MAX_FRAME_BYTES } from '../../../../shared/lounge/types';
import { openHostedChannel, type HostedChannel } from '../../../../shared/platform/hostedChannel';
import { encodeBase64, decodeBase64 } from '../remoteChat/hostedBytes';
import { encodeBulkIpc } from '../remoteChat/bulkIpc';
import { decodeBulkRelay, isBulkRelay } from '../../../../shared/remote-chat/bulkRelayWire';
import { decodeRelay } from '../../../../shared/remote-chat/relayWire';
import { BULK_LIMITS } from '../../../../shared/remote-chat/bulkLimits';

const CHUNK_BYTES = 256 * 1024;
const MAX_QUEUE_BYTES = 8 * 1024 * 1024;
const MAX_QUEUE_MESSAGES = 64;
const ASSEMBLY_TIMEOUT_MS = 20_000;
type Endpoint = 'messages' | 'transfers';
type Event = { type: 'ready' } | { type: 'binary'; data: string }
  | { type: 'chunk'; offset: number; total: number; data: string };

/** The host derives the fixed endpoint from its signed-in identity; no URL crosses this transport. */
export class HostedLoungeSocket implements ChatSocket {
  readyState = 0;
  bufferedAmount = 0;
  bulkAvailable = false;
  onbulk: ChatSocket['onbulk'] = null;
  onopen: ChatSocket['onopen'] = null;
  onmessage: ChatSocket['onmessage'] = null;
  onclose: ChatSocket['onclose'] = null;
  onerror: ChatSocket['onerror'] = null;
  private readonly channel: Promise<HostedChannel<null>>;
  private binaryRelay = false;
  private outgoing = Promise.resolve();
  private queued = 0;
  private incoming?: { bytes: Uint8Array; offset: number; timer: ReturnType<typeof setTimeout> };

  constructor(identity: GuiCloudIdentity, private readonly endpoint: Endpoint) {
    this.channel = openHostedChannel<null, Event>({ command: 'hosted_lounge_open', args: { identity, endpoint },
      onEvent: event => this.receive(event),
      onState: state => { if (state === 'closed') this.finish(); },
    });
    void this.channel.catch(() => this.finish());
  }

  send(data: string) {
    if (this.readyState !== 1 || data.length > MAX_FRAME_BYTES) throw new Error('client.lounge.sendFailed');
    void this.enqueue(new TextEncoder().encode(data), false);
  }

  async sendBulk(id: string, records: readonly Uint8Array[]) {
    if (!this.bulkAvailable || !records.length || records.length > BULK_LIMITS.sendBatchRecords) {
      throw new Error('client.lounge.fileUnavailable');
    }
    // Leave one record of headroom for batch and session headers in the 256 KiB host command.
    const limit = Math.floor(CHUNK_BYTES / BULK_LIMITS.recordBytes) - 1;
    for (let i = 0; i < records.length; i += limit) {
      await this.enqueue(encodeBulkIpc(id, records.slice(i, i + limit)), true);
      if (this.readyState !== 1) throw new Error('client.lounge.fileUnavailable');
    }
  }

  private enqueue(bytes: Uint8Array, binary: boolean) {
    if (bytes.length > MAX_FRAME_BYTES || this.bufferedAmount + bytes.length > MAX_QUEUE_BYTES
      || this.queued >= MAX_QUEUE_MESSAGES) throw new Error('client.lounge.sendFailed');
    this.bufferedAmount += bytes.length; this.queued++;
    this.outgoing = this.outgoing.then(async () => {
      const channel = await this.channel;
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        if (this.readyState !== 1) return;
        await channel.request('hosted_lounge_send', { offset, total: bytes.length,
          ...(binary && { binary: true }),
          data: encodeBase64(bytes.subarray(offset, offset + CHUNK_BYTES)) });
      }
    }).catch(() => this.finish()).finally(() => { this.bufferedAmount -= bytes.length; this.queued--; });
    return this.outgoing;
  }

  private binary(data: string) {
    if (!this.binaryRelay || data.length > 32 * 1024) throw new Error('invalid-frame');
    const bytes = decodeBase64(data);
    if (!isBulkRelay(bytes)) { this.onmessage?.({ data: decodeRelay(bytes) }); return; }
    if (!this.bulkAvailable) throw new Error('unnegotiated-image-record');
    const { sessionId, record } = decodeBulkRelay(bytes);
    this.onbulk?.(sessionId, record);
  }

  private receive(event: Event) {
    if (this.readyState === 3) return;
    if (event.type === 'ready') {
      if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); }
      return;
    }
    try {
      if (event.type === 'binary') { this.binary(event.data); return; }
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
        const data = new TextDecoder('utf-8', { fatal: true }).decode(input.bytes);
        if (this.endpoint === 'transfers' && !this.bulkAvailable && data.startsWith('{')) {
          const frame = JSON.parse(data) as Record<string, unknown>;
          if (frame.type === 'chat-policy') {
            // Older gateways can provide CSB1 control traffic without supporting CSF1 records.
            this.binaryRelay = frame.binaryRelay === true;
            this.bulkAvailable = this.binaryRelay && frame.fileBulkV1 === true;
          }
        }
        this.onmessage?.({ data });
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
    this.binaryRelay = false;
    this.bulkAvailable = false;
    clearTimeout(this.incoming?.timer); this.incoming = undefined;
    void this.channel?.then(channel => channel.close()).catch(() => {
      // The bounded stream lease closes the host socket when the client is unreachable.
    });
  }
}
