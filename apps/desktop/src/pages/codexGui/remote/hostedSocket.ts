import { uiText } from '../../../../../../shared/localization/uiText';
import { openHostedChannel, type HostedChannel } from '../../../../../../shared/platform/hostedChannel';
import type { ChatSocket } from '../../../../../../shared/remote-chat/client/socket';
import type { GuiCloudIdentity } from '../../../../../../shared/conversation/remote/types';
import { decodeGuiBulkBatch } from './nativeBulkSocket';
import { encodeBulkIpc } from '../../../remoteChat/bulkIpc';
import { encodeBase64 } from '../../../remoteChat/hostedBytes';

interface Batch { sequence: number; events: ({ type: 'message'; data: string } | { type: 'closed'; code: number })[] }
const MAX_BUFFER_BYTES = 4 * 1024 * 1024;

/** All cloud and peer sockets belong to the serving client. This view only uses its authenticated stream. */
export class HostedGuiSocket implements ChatSocket {
  readyState = 0;
  bufferedAmount = 0;
  bulkAvailable = false;
  onbulk: ChatSocket['onbulk'] = null;
  onopen: ChatSocket['onopen'] = null;
  onmessage: ChatSocket['onmessage'] = null;
  onclose: ChatSocket['onclose'] = null;
  onerror: ChatSocket['onerror'] = null;
  private started?: Promise<HostedChannel<null>>;
  private outgoing = Promise.resolve();

  constructor(private readonly identity?: GuiCloudIdentity, private readonly nativeTraversal = false) {
    queueMicrotask(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen?.(); } });
  }

  async hostChannel(): Promise<HostedChannel<unknown>> {
    if (!this.started || this.readyState !== 1) throw new Error('PATH_UNAVAILABLE');
    const channel = await this.started;
    if (this.readyState !== 1) throw new Error('PATH_UNAVAILABLE');
    return channel;
  }

  send(data: string) {
    if (this.readyState !== 1) throw new Error(uiText('client.workspaceActions.disconnectedPleaseReconnect'));
    const frame = JSON.parse(data) as Record<string, unknown>;
    if (!this.started) { this.open(frame); return; }
    const bytes = new TextEncoder().encode(data).length;
    this.reserve(bytes);
    this.outgoing = this.outgoing.then(async () => {
      const channel = await this.started;
      if (this.readyState === 1) await channel?.request('gui_remote_send', { request: { message: frame } });
    }).catch(() => { if (frame.type !== 'diagnostic') this.finish(1006); })
      .finally(() => { this.bufferedAmount -= bytes; });
  }

  private open(frame: Record<string, unknown>) {
    const file = !this.identity;
    if (frame.type !== (file ? 'file-relay-authenticate' : 'authenticate')) throw new Error('INVALID_RECORD');
    this.started = openHostedChannel<null, Batch>({
      command: file ? 'gui_remote_file_open' : 'gui_remote_open',
      args: { request: file ? { sessionId: frame.sessionId, ticket: frame.ticket }
        : { deviceId: frame.deviceId, publicKey: frame.publicKey, resume: frame.resume, identity: this.identity,
          ...(this.nativeTraversal ? { nativeTraversal: true } : {}) } },
      onEvent: batch => this.deliver(batch), onBinary: data => this.deliverBulk(data),
      onState: state => { if (state === 'closed') this.finish(1006); },
    });
    void this.started.then(channel => { if (this.readyState === 3) return channel.close(); })
      .catch(() => this.finish(1006));
  }

  private deliver(batch: Batch) {
    if (this.readyState !== 1) return;
    try {
      for (const event of batch.events) {
        if (this.readyState !== 1) break;
        if (event.type === 'closed') { this.finish(event.code); break; }
        const frame = JSON.parse(event.data) as { type?: string; fileBulkV1?: boolean };
        if (frame.type === 'chat-policy' || frame.type === 'file-relay-ready') {
          this.bulkAvailable = frame.fileBulkV1 === true;
        }
        this.onmessage?.({ data: event.data });
      }
      this.ack(batch.sequence, false);
    } catch { this.finish(1006); }
  }

  private deliverBulk(data: ArrayBuffer) {
    if (this.readyState !== 1) return;
    try {
      const { sequence, records } = decodeGuiBulkBatch(data);
      for (const { sessionId, record } of records) {
        if (this.readyState === 1) this.onbulk?.(sessionId, record);
      }
      this.ack(sequence, true);
    } catch { this.finish(1006); }
  }

  private ack(sequence: number, bulk: boolean) {
    if (!sequence || this.readyState !== 1) return;
    void this.started?.then(channel => channel.request('gui_remote_ack', { request: { sequence, bulk } }))
      .catch(() => this.finish(1006));
  }

  private reserve(bytes: number) {
    if (this.bufferedAmount + bytes > MAX_BUFFER_BYTES) {
      throw new Error(uiText('client.workspaceActions.theConnectionIsBusyPleaseTryAgainShortly'));
    }
    this.bufferedAmount += bytes;
  }

  async sendBulk(sessionId: string, records: readonly Uint8Array[]) {
    if (this.readyState !== 1 || !this.bulkAvailable || !this.started) throw new Error('PATH_UNAVAILABLE');
    const bytes = encodeBulkIpc(sessionId, records);
    this.reserve(bytes.length);
    try { await (await this.started).request('gui_remote_bulk_send', { data: encodeBase64(bytes) }); }
    finally { this.bufferedAmount -= bytes.length; }
  }

  private finish(code: number) {
    if (this.readyState === 3) return;
    this.close(); this.onclose?.({ code });
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3; this.bulkAvailable = false;
    void this.started?.then(channel => channel.close()).catch(() => {
      // Stream leases release the worker if the serving client cannot be reached.
    });
  }
}
