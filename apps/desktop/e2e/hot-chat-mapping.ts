import { createMappingConnection } from '../../../shared/port-mapping/connection';
import { RemoteMappingStreams } from '../../../shared/port-mapping/remoteStreams';
import type { MappingSocket } from '../../../shared/port-mapping/socket';
import { STREAM_OPERATION } from '../../../shared/port-mapping/streamMux';
import type { ChatLink } from '../../../shared/remote-chat/link';
import type { RpcRequest } from '../../../shared/remote-chat/protocol';

export function mappingHost(link: ChatLink) {
  const streams = new RemoteMappingStreams(link);
  const resource = crypto.randomUUID();
  return async (message: RpcRequest) => {
    if (message.method === 'connect') return { protocolVersion: 1, approvals: [], portStreamsV1: true };
    const body = message.body as Record<string, unknown>;
    if (body.operation === 'guiResourceOpen') return resource;
    if (body.operation === STREAM_OPERATION && body.resource === resource) return streams.request(body);
    if (body.operation === 'guiResourceClose' && body.id === resource) { streams.closeResource(resource); return; }
    return body;
  };
}

export function mappingViewer(create: Parameters<typeof createMappingConnection>[0], startChat: () => void) {
  const mapping = createMappingConnection(create);
  let stream: MappingSocket | undefined;
  return {
    start: mapping.start,
    startChat,
    ready: () => mapping.snapshot().ready,
    async open(url: string) {
      const id = await mapping.files.openResource(url);
      stream = await mapping.files.stream!(id, url);
    },
    async echo(text: string) {
      if (!stream) throw new Error('No mapping stream');
      const data = new TextEncoder().encode(text);
      const reply = new Uint8Array(data.length);
      const write = stream.write(data);
      for (let offset = 0; offset < reply.length;) {
        const part = await stream.read();
        if (part.eof) throw new Error('Unexpected end of mapped stream');
        reply.set(part.data, offset);
        offset += part.data.length;
      }
      await write;
      return new TextDecoder().decode(reply);
    },
    stop: mapping.stop,
  };
}

declare global { interface Window { hotMapping: ReturnType<typeof mappingViewer> } }
