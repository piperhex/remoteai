// @vitest-environment jsdom
import net from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '../../../api/backend';
import { LinkSocketFixture } from '../../../../../../shared/terminal/testing/linkSocketFixture';
import { RemoteMappingStreams } from '../../../../../../shared/port-mapping/remoteStreams';
import { BulkCipher } from '../../../../../../shared/remote-chat/bulkCipher';
import { BulkTransport, type BinaryChannel } from '../../../../../../shared/remote-chat/bulkTransport';
import { MappingStreamClient } from '../../../../../../shared/port-mapping/streamClient';
import { PortForwardingService } from '../../../../../../shared/port-mapping/service';
import { HostedMappingTunnel } from './hostedTunnel';
import { hostedListenerRequest } from './hostedListener';
import type { MappingStreamLink } from '../../../../../../shared/port-mapping/streamMux';
import type { TerminalLinkRequest } from '../../../../../../shared/terminal/links';

vi.mock('../../../api/backend', () => ({ invoke: vi.fn() }));
vi.mock('./hostedListener', () => ({ hostedListenerRequest: vi.fn() }));
vi.mock('../../../../../../shared/platform/localBackend', async () => await import('../../../api/backend'));
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
afterEach(() => vi.clearAllMocks());

async function fixture(server: net.Server, port = 0) {
  await new Promise<void>(resolve => server.listen(port, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const sockets = new LinkSocketFixture();
  vi.mocked(invoke).mockImplementation((_name, args) => sockets.request(
    (args as { request: TerminalLinkRequest }).request) as ReturnType<typeof invoke>);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const transports: BulkTransport[] = [];
  const deliver = (side: number, path: 'direct' | 'relay', bytes: Uint8Array) => {
    const timer = setTimeout(() => {
      timers.delete(timer); transports[1 - side].receive(bytes, path);
    }, 30);
    timers.add(timer);
  };
  for (let side = 0; side < 2; side++) {
    const transport = new BulkTransport({ available: () => true, send: async bytes => deliver(side, 'relay', bytes) });
    const channel: BinaryChannel = { readyState: 'open', bufferedAmount: 0,
      send: bytes => deliver(side, 'direct', bytes), close() {}, onLow: () => () => {}, onClose() {},
      onMessage() {} };
    transport.attach(channel); transport.setMode('direct'); transports.push(transport);
  }
  const links: MappingStreamLink[] = transports.map((bulk, side) => ({ bulk, createBulkCipher: identity =>
    new BulkCipher(new Uint8Array(32).fill(37), { ...identity, desktop: side === 1,
      sessionId: 'authenticated-test-session', desktopKey: 'host', clientKey: 'viewer' }) }));
  const host = new RemoteMappingStreams(links[1]);
  let failReceiver = () => {};
  const streams = new MappingStreamClient({ link: () => links[0], random: randomBytes, supported: () => true,
    register: async options => {
      failReceiver = options.failed;
      return { close() {}, unbind() {}, bind: async () => {} };
    },
    request: async <T>(body: object) => {
      await wait(30);
      const result = 'request' in body
        ? await sockets.request(body.request as TerminalLinkRequest)
        : await host.request(body as Record<string, unknown>);
      await wait(30); return result as T;
    } });
  return { origin, streams, failReceiver: () => failReceiver(),
    close: async () => {
      streams.close(); host.close(); transports.forEach(value => value.close());
      timers.forEach(clearTimeout); await sockets.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    } };
}

it('keeps concurrent TCP streams independent when one consumer leaves a shared link', async () => {
  const service = await fixture(net.createServer(socket => socket.pipe(socket)));
  const first = new AbortController();
  const second = new AbortController();
  try {
    const [one, two] = await Promise.all([
      service.streams.open('first', service.origin, undefined, first.signal),
      service.streams.open('second', service.origin, undefined, second.signal),
    ]);
    await Promise.all([one.write(Buffer.from('one')), two.write(Buffer.from('two'))]);
    expect(Buffer.from((await one.read()).data).toString()).toBe('one');
    expect(Buffer.from((await two.read()).data).toString()).toBe('two');
    first.abort();
    await expect(one.read()).rejects.toThrow('closed');
    await two.write(Buffer.from('remaining'));
    expect(Buffer.from((await two.read()).data).toString()).toBe('remaining');
    second.abort();
    await expect(two.read()).rejects.toThrow('closed');
  } finally { await service.close(); }
});

it('stops real TCP forwarding after receiver failure without silently downgrading', async () => {
  const service = await fixture(net.createServer(socket => socket.pipe(socket)));
  try {
    const first = await service.streams.open('resource', service.origin);
    await first.write(Buffer.from('before'));
    expect(Buffer.from((await first.read()).data).toString()).toBe('before');
    const pending = expect(first.read()).rejects.toThrow('closed');
    service.failReceiver(); await pending;
    await expect(service.streams.open('resource', service.origin)).rejects.toThrow('重新连接');
  } finally { await service.close(); }
});

async function echo(port: number, payload: string) {
  const socket = net.connect(port, '127.0.0.1');
  try {
    socket.write(payload);
    const [bytes] = await once(socket, 'data');
    expect(bytes.toString()).toBe(payload);
  } finally { socket.destroy(); }
}

it('rebinds the same loopback port and transfers new bytes over a fresh link after a disconnect', async () => {
  const local = new LinkSocketFixture();
  const reservation = await local.request({ type: 'listen' });
  if (reservation.type !== 'listener') throw new Error('Expected a listener');
  const localPort = reservation.port;
  await local.close();
  vi.mocked(hostedListenerRequest).mockImplementation(request => {
    if (request.type === 'udpListen') throw new Error('Expected TCP');
    return local.request(request);
  });
  const server = net.createServer(socket => socket.pipe(socket));
  let peer = await fixture(server);
  const remotePort = Number(new URL(peer.origin).port);
  const open = vi.fn(async () => crypto.randomUUID());
  const close = vi.fn(async () => {});
  const manager = new PortForwardingService({
    openResource: open, closeResource: close, link: vi.fn(),
    stream: (resource, url) => peer.streams.open(resource, url),
  }, [], { resumeOnDisconnect: true, createId: () => 'real-tcp',
    createTunnel: (client, options) => new HostedMappingTunnel(client, options) });
  const id = manager.save({ remotePort, localPort });
  try {
    manager.setConnected(true);
    await manager.start(id);
    await echo(localPort, 'before');
    peer.failReceiver();
    manager.setConnected(false);
    await vi.waitFor(() => expect(manager.snapshot()[0].status).toBe('stopped'));
    await peer.close();
    expect(close).toHaveBeenCalledOnce();
    peer = await fixture(server, remotePort);
    manager.setConnected(true);
    await vi.waitFor(() => expect(manager.snapshot()[0].status).toBe('running'));
    await echo(localPort, 'after');
    expect(open).toHaveBeenCalledTimes(2);
  } finally {
    await manager.stop(id);
    manager.dispose();
    await local.close();
    await peer.close();
  }
});
