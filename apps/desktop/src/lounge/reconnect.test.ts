import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HistorySyncConnection, type LoungeSyncTransport } from '../../../../shared/lounge/syncConnection';
import { AttachmentConnection } from '../../../../shared/lounge/attachmentConnection';
import { LoungeController } from '../../../../shared/lounge/controller';
import { SyncArchive } from '../../../../shared/lounge/syncArchive';
import type { ChatSocket } from '../../../../shared/remote-chat/client/socket';
import type { PeerOptions } from '../../../../shared/remote-chat/protocol';
import { keyPair } from '../../../../shared/remote-chat/cipher';

class Socket implements ChatSocket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 1; bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  send = vi.fn(); close = vi.fn();
  constructor() { Socket.instances.push(this); }
  receive(data: object) { this.onmessage?.({ data: JSON.stringify(data) }); }
  fail() { this.onclose?.({ code: 1006 }); }
}
const active: { stop: () => void }[] = [];
const transport: LoungeSyncTransport = {
  randomBytes: length => new Uint8Array(length).fill(1), retryRandom: () => 1,
  createPeer: () => { throw new Error('Unexpected P2P attempt in authentication fixture'); },
  createSocket: () => new Socket(),
};
function sync(authorize = async () => ({ ticket: 'test' })) {
  const archive = new SyncArchive({ owner: 'self', store: { save: async () => {},
    page: async () => ({ messages: [] }) }, flush: async () => {}, restored: () => {}, current: () => true,
    accept: () => true });
  return new HistorySyncConnection({ baseUrl: 'http://fixture', deviceId: 'pc', transport, archive,
    authorize, error: () => {} });
}
function attachments(authorize = async () => ({ ticket: 'test' })) {
  return new AttachmentConnection({ baseUrl: 'http://fixture', deviceId: 'pc', transport, authorize,
    randomId: () => crypto.randomUUID(),
    source: async () => undefined });
}
beforeEach(() => { vi.useFakeTimers(); Socket.instances = []; vi.stubGlobal('WebSocket', Socket); });
afterEach(() => { active.splice(0).forEach(client => client.stop()); vi.useRealTimers(); vi.unstubAllGlobals(); });

const photo = { id: 'image', name: 'photo.png', device: 'source', grant: 'grant', size: 128,
  mime: 'image/png', kind: 'image' as const };

it('starts a waiting image as soon as the socket registers, without advancing a background timer', async () => {
  const client = attachments(); active.push(client); client.start();
  await vi.advanceTimersByTimeAsync(0);
  const socket = Socket.instances[0];
  const result = expect(client.open(photo)).rejects.toThrow('client.lounge.fileUnavailable');
  expect(socket.send).not.toHaveBeenCalled();
  socket.receive({ type: 'sync-registered' });
  await Promise.resolve();
  expect(socket.send).toHaveBeenCalledOnce();
  const request = JSON.parse(socket.send.mock.calls[0][0]);
  expect(request).toMatchObject({ type: 'attachment-connect', grant: photo.grant });
  expect(request.id).not.toBe(photo.id);
  socket.receive({ type: 'attachment-peer', id: request.id, fileId: 'different', desktop: false, sessionId: 'stale' });
  expect(JSON.parse(socket.send.mock.calls[1][0])).toEqual({ type: 'peer-close', sessionId: 'stale' });
  socket.receive({ type: 'attachment-unavailable', id: request.id });
  await result;
  client.stop();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([true, false])('sends the first relay probe without a timer on the paired socket (sender=%s)', async sender => {
  const client = new AttachmentConnection({
    baseUrl: 'http://fixture', deviceId: 'pc', randomId: () => 'request',
    authorize: async () => ({ ticket: 'test' }), source: async () => undefined,
    transport: { ...transport, createPeer: () => ({ offer: async () => {}, accept: async () => {}, close: () => {} }) },
  });
  active.push(client); client.start();
  await vi.advanceTimersByTimeAsync(0);
  const socket = Socket.instances[0];
  socket.receive({ type: 'sync-registered' });
  const pending = sender ? undefined : client.open(photo);
  socket.receive({ type: 'attachment-peer', id: 'request', fileId: photo.id, desktop: sender, iceServers: [],
    sessionId: 'first-probe', expiresAt: Date.now() + 60_000,
    publicKey: keyPair(size => new Uint8Array(size).fill(2)).publicKey });
  await vi.advanceTimersByTimeAsync(0);
  const frames = socket.send.mock.calls.map(([raw]) => JSON.parse(raw));
  expect(frames).toContainEqual(expect.objectContaining({ type: 'relay', sessionId: 'first-probe' }));
  if (pending) client.release(await pending);
  client.stop();
  expect(vi.getTimerCount()).toBe(0);
});

function pairedAttachment(side: number, receive: ((payload: string) => void)[]) {
  let connect!: PeerOptions['channel'];
  const client = new AttachmentConnection({
    baseUrl: 'http://fixture', deviceId: String(side), randomId: () => 'request',
    authorize: async () => ({ ticket: 'test' }),
    source: async () => ({ name: photo.name, mime: photo.mime, size: 1, read: async () => 'eA==' }),
    transport: { ...transport, randomBytes: size => new Uint8Array(size).fill(side + 1), createPeer: options => {
      connect = options.channel;
      return { offer: async () => {}, accept: async () => {}, close: () => {} };
    } },
  });
  active.push(client);
  client.start();
  const open = () => connect({ readyState: 'open', bufferedAmount: 0, close() {}, onOpen() {}, onClose() {},
    onMessage: listener => { receive[side] = listener; },
    send: payload => queueMicrotask(() => receive[1 - side](payload)),
  });
  return { client, open };
}

it.each([
  { id: photo.id, initial: 'direct' },
  { id: 'mind-map-' + '1'.repeat(64), initial: 'connecting' },
])('uses the direct startup policy for the paired attachment ($initial)', async ({ id, initial }) => {
  const receive: ((payload: string) => void)[] = [];
  const sender = pairedAttachment(0, receive), receiver = pairedAttachment(1, receive);
  await vi.advanceTimersByTimeAsync(0);
  const keys = Socket.instances.map(socket => {
    socket.onopen?.();
    socket.receive({ type: 'sync-registered' });
    return JSON.parse(socket.send.mock.calls[0][0]).publicKey;
  });
  const pending = receiver.client.open({ ...photo, id, size: 1 });
  const request = JSON.parse(Socket.instances[1].send.mock.calls[1][0]);
  Socket.instances.forEach((socket, i) => socket.receive({ type: 'attachment-peer', id: request.id, fileId: id,
    desktop: i === 0, iceServers: [], sessionId: 'paired', expiresAt: Date.now() + 60_000, publicKey: keys[1 - i] }));
  const peer = await pending;
  sender.open(); receiver.open();
  await vi.advanceTimersByTimeAsync(0);
  expect(peer.link.connectionMode).toBe(initial);
  if (initial === 'connecting') await vi.advanceTimersByTimeAsync(250);
  expect(peer.link.connectionMode).toBe('direct');
  const result = peer.exchange.read(0, 1, true);
  await vi.advanceTimersByTimeAsync(10);
  await expect(result).resolves.toBe('eA==');
  receiver.client.release(peer);
});

it('clears registration waits immediately on cancellation and stop', async () => {
  const client = attachments(); active.push(client); client.start();
  await vi.advanceTimersByTimeAsync(0);
  const abort = new AbortController();
  const cancelled = expect(client.open(photo, abort.signal)).rejects.toThrow('client.lounge.fileUnavailable');
  const stopped = expect(client.open(photo)).rejects.toThrow('client.lounge.fileUnavailable');
  abort.abort(); await cancelled;
  client.stop(); await stopped;
  expect(Socket.instances[0].send).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([{ create: sync, initial: 1000 }, { create: attachments, initial: 2000 }])(
  'backs off lounge transport failures ($initial ms window) until sync registration', async ({ create, initial }) => {
    const client = create(); active.push(client); client.start(); await vi.advanceTimersByTimeAsync(0);
    for (const delay of [initial, initial * 2, initial * 4]) {
      const count = Socket.instances.length, socket = Socket.instances.at(-1)!;
      const staleClose = socket.onclose!;
      socket.onopen?.(); socket.fail(); staleClose({ code: 1006 });
      await vi.advanceTimersByTimeAsync(delay - 1); expect(Socket.instances).toHaveLength(count);
      await vi.advanceTimersByTimeAsync(1); expect(Socket.instances).toHaveLength(count + 1);
    }
    Socket.instances.at(-1)!.receive({ type: 'sync-registered' }); Socket.instances.at(-1)!.fail();
    await vi.advanceTimersByTimeAsync(initial); expect(Socket.instances).toHaveLength(5);
    client.stop(); await vi.advanceTimersByTimeAsync(60_000);
    expect(Socket.instances).toHaveLength(5); expect(vi.getTimerCount()).toBe(0);
  });

it.each([sync, attachments])('ignores authorization finishing after a lounge connection stops', async create => {
  let finish!: (value: { ticket: string }) => void;
  const client = create(() => new Promise(resolve => { finish = resolve; })); active.push(client);
  client.start(); client.stop(); finish({ ticket: 'stale' });
  await vi.advanceTimersByTimeAsync(60_000); expect(Socket.instances).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it.each([{ create: sync, initial: 1000 }, { create: attachments, initial: 2000 }])(
  'manual lounge transport retry skips one wait ($initial ms window)', async ({ create, initial }) => {
  const client = create(); active.push(client); client.start(); await vi.advanceTimersByTimeAsync(0);
  Socket.instances[0].fail(); client.retryNow(); client.retryNow();
  await vi.advanceTimersByTimeAsync(0); expect(Socket.instances).toHaveLength(2);
  Socket.instances[1].fail();
  await vi.advanceTimersByTimeAsync(initial * 2 - 1); expect(Socket.instances).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1); expect(Socket.instances).toHaveLength(3);
});

it('network wake also recovers the live history and attachment subscriptions exactly once', async () => {
  let wake!: () => void;
  const client = new LoungeController({ baseUrl: 'http://fixture', authorize: async () => ({ ticket: 'test' }),
    sync: transport, history: { save: async () => {}, get: async () => undefined, page: async () => ({ messages: [] }) } },
    { retryRandom: () => 1, isVisible: () => true, randomId: () => 'id',
      subscribe: listener => { wake = listener; return () => {}; } });
  active.push(client); client.start(); await vi.advanceTimersByTimeAsync(0);
  Socket.instances[0].receive({ type: 'ready', attachments: true, deviceSync: true,
    user: { id: 'self', account: 'self@test' } });
  await vi.advanceTimersByTimeAsync(0); expect(Socket.instances).toHaveLength(3);
  Socket.instances.forEach(socket => socket.fail()); wake(); wake();
  await vi.advanceTimersByTimeAsync(0); expect(Socket.instances).toHaveLength(6);
  client.stop(); wake(); await vi.advanceTimersByTimeAsync(60_000);
  expect(Socket.instances).toHaveLength(6); expect(vi.getTimerCount()).toBe(0);
});

it('lounge wake is immediate but does not clear failures, overlap handshakes, or restart after stop', async () => {
  let wake!: () => void;
  const client = new LoungeController({ baseUrl: 'http://fixture', authorize: async () => ({ ticket: 'test' }) },
    { retryRandom: () => 1, isVisible: () => true, randomId: () => 'id',
      subscribe: listener => { wake = listener; return () => {}; } });
  active.push(client); client.start(); await vi.advanceTimersByTimeAsync(0);
  Socket.instances[0].onopen?.(); Socket.instances[0].fail();
  wake(); wake(); await vi.advanceTimersByTimeAsync(0); expect(Socket.instances).toHaveLength(2);
  Socket.instances[1].onopen?.(); Socket.instances[1].fail();
  await vi.advanceTimersByTimeAsync(1999); expect(Socket.instances).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(1); expect(Socket.instances).toHaveLength(3);
  Socket.instances[2].receive({ type: 'ready', user: { id: 'self', account: 'self@test' } });
  Socket.instances[2].fail(); await vi.advanceTimersByTimeAsync(1000); expect(Socket.instances).toHaveLength(4);
  client.stop(); wake(); await vi.advanceTimersByTimeAsync(60_000); expect(Socket.instances).toHaveLength(4);
});
