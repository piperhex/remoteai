import { openHostedChannel, type HostedChannel } from '../../../../../../shared/platform/hostedChannel';
import type { TerminalLinkReply, TerminalLinkRequest } from '../../../../../../shared/terminal/links';
import type { UdpListenerFactory } from '../../../../../../shared/port-mapping/udpTunnel';
import { UDP_PROTOCOL_VERSION } from '../../../../../../shared/port-mapping/datagrams';

type Request = (TerminalLinkRequest & { scope?: string })
  | { type: 'listen'; port?: number } | { type: 'accept' | 'stop'; scope: string }
  | { type: 'udpListen'; port: number; version: number };
const listeners = new Map<string, HostedChannel<TerminalLinkReply>>();

export async function openHostedListenerUrl(value: string): Promise<void> {
  const url = new URL(value);
  const channel = [...listeners.values()].find(entry => entry.result.type === 'listener'
    && String(entry.result.port) === url.port);
  if (!channel || url.hostname !== '127.0.0.1') throw new Error('PATH_UNAVAILABLE');
  await channel.request('hosted_mapping_open_link', { url: value });
}

/** The backend replaces scope with the channel-owned listener capability. No arbitrary connect command is exposed. */
export async function hostedListenerRequest(request: Request): Promise<TerminalLinkReply> {
  if (request.type === 'listen' || request.type === 'udpListen') {
    let ended = false;
    let bound: HostedChannel<TerminalLinkReply> | undefined;
    const channel = await openHostedChannel<TerminalLinkReply, never>({
      command: 'hosted_mapping_open', args: { request }, onEvent: () => {},
      onState: state => { if (state === 'closed') {
        ended = true;
        for (const [id, entry] of listeners) { if (entry === bound) listeners.delete(id); }
      } },
    });
    bound = channel;
    if (ended) { await channel.close(); throw new Error('PATH_UNAVAILABLE'); }
    if (channel.result.type !== 'listener') { await channel.close(); throw new Error('INVALID_RECORD'); }
    listeners.set(channel.result.id, channel);
    return channel.result;
  }
  const channel = listeners.get(request.scope ?? '');
  if (!channel) throw new Error('PATH_UNAVAILABLE');
  if (request.type === 'stop' || request.type === 'udpClose') {
    listeners.delete(request.scope ?? ''); await channel.close(); return { type: 'done' };
  }
  return channel.request('hosted_mapping_request', { request });
}

export const listenHostedUdp: UdpListenerFactory = async port => {
  const reply = await hostedListenerRequest({ type: 'udpListen', port, version: UDP_PROTOCOL_VERSION });
  if (reply.type !== 'listener') throw new Error('INVALID_RECORD');
  const request = (input: TerminalLinkRequest) => hostedListenerRequest({ ...input, scope: reply.id });
  return {
    read: async () => {
      const result = await request({ type: 'udpRead', id: reply.id });
      if (result.type !== 'datagrams') throw new Error('INVALID_RECORD');
      return result.packets;
    },
    write: async packets => { await request({ type: 'udpWrite', id: reply.id, packets }); },
    close: async () => { await request({ type: 'udpClose', id: reply.id }); },
  };
};
