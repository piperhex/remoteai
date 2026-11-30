import { beforeEach, expect, it, vi } from 'vitest';
import { HostedMappingTunnel } from './hostedTunnel';
import { hostedListenerRequest } from './hostedListener';
import type { ForwardingClient } from '../../../../../../shared/port-mapping/service';
import type { MappingSocket } from '../../../../../../shared/port-mapping/socket';
import { StreamBudget } from '../../../../../../shared/port-mapping/streamBudget';

vi.mock('./hostedListener', () => ({ hostedListenerRequest: vi.fn() }));
const flush = async () => { for (let index = 0; index < 50; index++) await Promise.resolve(); };
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => vi.clearAllMocks());

function fixture() {
  const download = deferred<{ data: Uint8Array; eof: boolean }>();
  const accepted = deferred<{ type: 'socket'; id: string }>();
  const remote: MappingSocket = { read: vi.fn(() => download.promise), write: vi.fn(async () => {}),
    close: vi.fn(), end: vi.fn(async () => {}) };
  const client: ForwardingClient = { openResource: vi.fn(), closeResource: vi.fn(), link: vi.fn(),
    stream: vi.fn().mockResolvedValueOnce({ close: vi.fn() }).mockResolvedValue(remote) };
  let accept = 0;
  vi.mocked(hostedListenerRequest).mockImplementation(async request => {
    if (request.type === 'listen') return { type: 'listener', id: 'listener', port: 9000 };
    if (request.type === 'accept') return ++accept === 1 ? accepted.promise : new Promise(() => {});
    if (request.type === 'read') return { type: 'data', data: btoa('\0\xff\r\n'), eof: true };
    return { type: 'done' };
  });
  const tunnel = new HostedMappingTunnel(client,
    { localPort: 9000, bridgeBudget: new StreamBudget(), onClosed: vi.fn() });
  return { tunnel, client, remote, download, accepted };
}

it('keeps downloads alive after upload EOF and forwards binary bytes through the client listener', async () => {
  const f = fixture(); await f.tunnel.resolve('resource', 'http://target:3000');
  f.accepted.resolve({ type: 'socket', id: 'accepted' }); await flush();
  expect(f.remote.write).toHaveBeenCalledWith(Uint8Array.of(0, 255, 13, 10));
  expect(f.remote.end).toHaveBeenCalledOnce(); expect(f.remote.close).not.toHaveBeenCalled();
  f.download.resolve({ data: Uint8Array.of(255, 0, 1), eof: true }); await flush();
  expect(hostedListenerRequest).toHaveBeenCalledWith({ type: 'write', scope: 'listener', id: 'accepted',
    data: btoa('\xff\0\x01') });
  expect(f.remote.close).toHaveBeenCalledOnce(); expect(f.client.link).not.toHaveBeenCalled();
  await f.tunnel.close();
  expect(hostedListenerRequest).toHaveBeenCalledWith({ type: 'stop', scope: 'listener' });
});

it('releases active sockets and late stream opens when the view closes', async () => {
  const f = fixture(); const late = deferred<MappingSocket>();
  vi.mocked(f.client.stream!).mockReset().mockResolvedValueOnce({ close: vi.fn() } as unknown as MappingSocket)
    .mockReturnValueOnce(late.promise);
  await f.tunnel.resolve('resource', 'http://target:3000');
  f.accepted.resolve({ type: 'socket', id: 'accepted' }); await flush();
  await f.tunnel.close(); late.resolve(f.remote); await flush();
  expect(f.remote.close).toHaveBeenCalled(); expect(f.remote.read).not.toHaveBeenCalled();
});

it('does not bind a client port when the target lacks encrypted stream support', async () => {
  const f = fixture(); delete f.client.stream;
  await expect(f.tunnel.resolve('resource', 'http://target:3000')).rejects.toThrow();
  expect(hostedListenerRequest).not.toHaveBeenCalled(); await f.tunnel.close();
});
