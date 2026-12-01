import { openHostedChannel, type HostedChannel } from '../../../../shared/platform/hostedChannel';
import { NativePath, type NativePathBridge } from '../../../../shared/remote-chat/nativePath';
import { decodeNativeBulkBatch, encodeNativeBulkBatch } from '../../../../shared/remote-chat/nativeBulkChannel';
import type { NativePathEvent, NativePathOptions } from '../../../../shared/remote-chat/nativePath';
import type { TcpEvent, TcpTransport } from './tcpTransport';
import { encodeBase64, decodeBase64 } from './hostedBytes';

export type HostedParent = () => Promise<HostedChannel<unknown>>;

/** Every path is a leased child of the authenticated relay, including during ICE replacement. */
class HostedPath<Event> {
  private channel?: Promise<HostedChannel<string>>;
  private closed = false;
  constructor(private readonly parent: HostedParent) {}

  open(command: string, request: object, event: (value: Event) => void, closed: () => void) {
    if (this.channel || this.closed) return Promise.reject(new Error('PATH_UNAVAILABLE'));
    this.channel = this.parent().then(parent => openHostedChannel<string, Event>({
      parent, command, args: { request }, onEvent: value => { if (!this.closed) event(value); },
      onState: state => { if (state === 'closed' && !this.closed) { this.closed = true; closed(); } },
    }));
    return this.channel.then(async channel => {
      if (this.closed) await channel.close();
      return channel.result;
    });
  }

  async request<T = void>(command: string, args?: Record<string, unknown>): Promise<T> {
    if (this.closed || !this.channel) throw new Error('PATH_UNAVAILABLE');
    const channel = await this.channel;
    if (this.closed) throw new Error('PATH_UNAVAILABLE');
    return channel.request<T>(command, args);
  }

  async close() {
    this.closed = true;
    await (await this.channel)?.close();
  }
}

export function hostedTcpTransport(parent: HostedParent): TcpTransport {
  const path = new HostedPath<TcpEvent>(parent);
  return {
    // Hosted pages retain the shared browser crypto; all OS sockets still belong to the serving client.
    open: (sessionId, generation, events, closed) => path.open('remote_tcp_open',
      { sessionId, generation }, events, closed),
    invoke: async <T,>(command: string, args?: Record<string, unknown>) => {
      if (command === 'remote_tcp_close') { await path.close(); return undefined as T; }
      return path.request<T>(command, args);
    },
  };
}

export function createHostedNativePath(options: NativePathOptions, parent: HostedParent) {
  const path = new HostedPath<NativePathEvent>(parent);
  const bridge: NativePathBridge = {
    open: (input, event) => path.open('remote_native_path_open',
      { sessionId: input.sessionId, bulk: Boolean(input.bulkChannel) }, event, () => event({ type: 'closed' })),
    send: (_id, text) => path.request('remote_native_path_send', { request: { text } }),
    bulkSend: (_id, generation, records) => path.request('remote_native_bulk_send',
      { generation, data: encodeBase64(encodeNativeBulkBatch(records)) }),
    bulkReceive: async () => decodeNativeBulkBatch(decodeBase64(
      await path.request<string>('remote_native_bulk_receive'))),
    close: () => path.close(),
    mediaOpen: (_id, viewId) => path.request('remote_native_media', { request: { viewId, action: 'open' } }),
    mediaStatus: (_id, viewId) => path.request('remote_native_media', { request: { viewId, action: 'status' } }),
    mediaClose: (_id, viewId) => path.request('remote_native_media', { request: { viewId, action: 'close' } }),
  };
  return new NativePath(options, bridge);
}
