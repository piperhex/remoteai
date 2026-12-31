import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMappingConnection } from '../../../../shared/port-mapping/connection';
import { ChatConnection, type ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { SessionClients } from '../../../../shared/remote-chat/client/sessionClients';
import { CONNECTION_ERRORS } from '../../../../shared/remote-chat/connectionErrors';
import { chatHandshake } from '../../../../shared/remote-chat/handshake';
import { basicChatHandshake } from '../../../../shared/remote-chat/testing/handshake';
import type { LinkOptions } from '../../../../shared/remote-chat/linkOptions';
import type { RpcMessage, RpcRequest } from '../../../../shared/remote-chat/protocol';
import type { TransferProgress } from '../../../../shared/remote-chat/uploadProgress';
import { HostIdentityError } from '../../../../shared/remote-chat/trustedHost';

const wire = vi.hoisted(() => ({
  links: [] as LinkOptions[], close: vi.fn(), relay: vi.fn(), accept: vi.fn(),
  send: vi.fn(async (_message: RpcMessage, _progress?: TransferProgress) => {}),
}));
vi.mock('../../../../shared/remote-chat/link', () => ({ ChatLink: class {
  resumable = true;
  constructor(options: LinkOptions) { wire.links.push(options); }
  offer = async () => {};
  send = wire.send;
  close = wire.close;
  acceptSignal = wire.accept;
  setRelayAvailable = wire.relay;
  setRelayQuotaBlocked = vi.fn();
  renew = vi.fn();
} }));

class Socket {
  static OPEN = 1;
  static all: Socket[] = [];
  readyState = 1;
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  onmessage?: (event: { data: string }) => void;
  send = vi.fn();
  close = vi.fn();
  constructor() { Socket.all.push(this); }
  receive(frame: object) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}

const baseUrl = 'https://test.invalid';
const authorize = vi.fn(async () => ({ baseUrl, accessToken: 'test' }));
const reuse = { baseUrl, scope: {}, account: 'account' };
const RPC_CAPACITY = 128;
const clients: ChatConnection[] = [];
type Options = ConstructorParameters<typeof ChatConnection>[0];
const events = () => ({ mode: vi.fn(), ready: vi.fn(), event: vi.fn(), error: vi.fn(), stage: vi.fn(),
  upload: vi.fn(), delivery: vi.fn(), relayIssue: vi.fn(), directEndpoints: vi.fn(), publicEndpoints: vi.fn() });
function connect(callbacks: ConnectionEvents, options: Partial<Options> = {}) {
  const client = new ChatConnection({ deviceId: 'pc', managePolicyMode: false, reuse, authorize, retryRandom: () => 1,
    randomBytes: size => crypto.getRandomValues(new Uint8Array(size)), createPeer: vi.fn(), ...callbacks, ...options });
  clients.push(client);
  return client;
}
function start(options: Partial<Options> = {}) {
  const handlers = events();
  const client = connect(handlers, options);
  client.start();
  return { handlers, client };
}
const tick = () => vi.advanceTimersByTimeAsync(0);
const session = { sessionId: 'session', expiresAt: 300_000 };
const mappingHandshake = { ...basicChatHandshake, portStreamsV1: true };
async function pair() {
  await tick();
  const socket = Socket.all.at(-1)!;
  socket.onopen?.();
  socket.receive({ type: 'paired', ...session, resumeToken: 'ab'.repeat(32), transportVersion: 2, iceServers: [] });
  await tick();
  return wire.links.at(-1)!;
}
function sent() { return wire.send.mock.calls.map(([request]) => request as RpcRequest); }
function reply(request: RpcRequest, data: unknown) {
  wire.links.at(-1)!.message({ kind: 'response', id: request.id, data });
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(100_000); vi.clearAllMocks();
  wire.links.length = Socket.all.length = 0;
  vi.stubGlobal('WebSocket', Socket);
});
afterEach(() => {
  clients.splice(0).forEach(client => client.stop());
  vi.useRealTimers(); vi.unstubAllGlobals();
});

it('shares the live log within a session and isolates it by account, computer and session lifetime', async () => {
  const first = start().client;
  const link = await pair();
  link.mode('relay');
  const second = start().client;
  expect(second.attempts).toBe(first.attempts);
  expect(second.attempts?.snapshot()[0].kind).toBe('connected');
  const otherDevice = start({ deviceId: 'other' }).client;
  const otherAccount = start({ reuse: { ...reuse, account: 'other' } }).client;
  await tick();
  for (const other of [otherDevice, otherAccount]) {
    expect(other.attempts).not.toBe(first.attempts);
    expect(other.attempts?.snapshot().map(row => row.kind)).toEqual(['opening']);
  }
  first.stop();
  expect(first.attempts).toBeUndefined();
  expect(second.attempts?.snapshot()[0].kind).toBe('connected');
  second.stop();
  first.start();
  await tick();
  expect(first.attempts?.snapshot().map(row => row.kind)).toEqual(['opening']);
});

it('coalesces simultaneous chat and mapping, retains the shared link until the last user leaves', async () => {
  const mapping = createMappingConnection(connect);
  mapping.start(); mapping.start();
  const chat = start();
  chat.client.start();
  const link = await pair();
  link.mode('relay');
  const handshake = chat.client.request('connect', chatHandshake);
  expect(authorize).toHaveBeenCalledOnce();
  expect(Socket.all).toHaveLength(1);
  expect(wire.links).toHaveLength(1);
  expect(sent()).toHaveLength(1);
  reply(sent()[0], { ...mappingHandshake, fileBulkV1: true, guiToolWatchV1: true });
  await handshake; await tick();
  expect(mapping.snapshot().ready).toBe(true);
  expect(chat.client.supportsGuiToolWatch).toBe(true);
  const accounts = start().client;
  expect(accounts.supportsGuiToolWatch).toBe(true);
  expect(sent()).toHaveLength(1);
  accounts.stop();
  expect(accounts.supportsGuiToolWatch).toBe(false);
  link.mode('direct');
  expect(chat.handlers.mode).toHaveBeenLastCalledWith('direct');
  expect(chat.handlers.ready).toHaveBeenCalledOnce();
  chat.client.stop(); chat.client.stop();
  expect(wire.close).not.toHaveBeenCalled();
  const url = 'http://127.0.0.1:8011';
  const resource = mapping.files.openResource(url);
  reply(sent().at(-1)!, 'handle');
  await expect(resource).resolves.toBe('handle');
  mapping.stop();
  expect(wire.close).toHaveBeenCalledOnce();
  expect(Socket.all[0].send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'peer-close', sessionId: 'session' }));
  expect(Socket.all[0].close).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('attaches chat to an existing direct mapping without replaying approvals or stale events', async () => {
  const mapping = createMappingConnection(connect);
  mapping.start();
  const link = await pair();
  link.mode('direct');
  reply(sent()[0], { ...mappingHandshake, approvals: ['old'] }); await tick();
  link.message({ kind: 'event', event: 'earlier' });
  const endpoints = { local: { host: '192.0.2.1', port: 4980, protocol: 'udp' as const } };
  link.directEndpoints?.(endpoints);
  Socket.all[0].receive({ type: 'relay-quota', reason: 'quota' }); await tick();
  const chat = start();
  expect(chat.handlers.ready).toHaveBeenCalledOnce();
  expect(chat.handlers.mode).toHaveBeenLastCalledWith('direct');
  expect(chat.handlers.directEndpoints).toHaveBeenCalledWith(endpoints);
  expect(chat.handlers.relayIssue).toHaveBeenCalledWith('quota');
  expect(chat.handlers.event).not.toHaveBeenCalled();
  const handshake = chat.client.request('connect', chatHandshake);
  expect(sent()).toHaveLength(2);
  const updated = { ...basicChatHandshake, approvals: ['fresh'] };
  reply(sent()[1], updated);
  await expect(handshake).resolves.toEqual(updated);
  mapping.stop();
  link.message({ kind: 'event', event: 'live' });
  expect(chat.handlers.event).toHaveBeenCalledExactlyOnceWith('live');
  expect(wire.close).not.toHaveBeenCalled();
  expect(authorize).toHaveBeenCalledOnce();
});

it('a late mapping or a brief path outage does not reset chat directory subscriptions', async () => {
  const chat = start();
  const link = await pair();
  link.mode('direct');
  const handshake = chat.client.request('connect', chatHandshake);
  reply(sent()[0], mappingHandshake);
  await handshake;
  const mapping = createMappingConnection(connect);
  mapping.start();
  expect(mapping.snapshot().ready).toBe(true);
  link.mode('connecting');
  expect(mapping.snapshot().ready).toBe(false);
  const waiting = start();
  expect(waiting.handlers.ready).not.toHaveBeenCalled();
  link.mode('relay');
  expect(waiting.handlers.ready).toHaveBeenCalledOnce();
  expect(chat.handlers.ready).toHaveBeenCalledOnce();
  expect(mapping.snapshot().ready).toBe(true);
  expect(sent()).toHaveLength(1);
  mapping.stop();
});

it('isolates in-flight RPCs, progress, task receipts and late replies after detach and reattach', async () => {
  const first = start(), second = start();
  const link = await pair();
  link.mode('direct');
  const a = first.client.request('request', {
    operation: 'send', threadId: 'a', images: ['data:image/png;base64,MA=='],
  });
  const b = second.client.request('request', { operation: 'list' });
  const [one, two] = sent();
  expect(one.id).not.toBe(two.id);
  wire.send.mock.calls[0][1]?.(0.5);
  expect(first.handlers.upload).toHaveBeenCalledOnce();
  expect(first.handlers.delivery).toHaveBeenCalled();
  expect(second.handlers.upload).not.toHaveBeenCalled();
  expect(second.handlers.delivery).not.toHaveBeenCalled();
  const cancelled = expect(a).rejects.toThrow();
  first.client.stop();
  await cancelled;
  link.message({ kind: 'event', event: 'live' });
  expect(first.handlers.event).not.toHaveBeenCalled();
  first.client.start();
  const c = first.client.request('request', { operation: 'list' });
  const three = sent()[2];
  expect(three.id).not.toBe(one.id);
  reply(one, 'stale'); reply(three, 'new'); reply(two, 'second');
  await expect(c).resolves.toBe('new');
  await expect(b).resolves.toBe('second');
  expect(wire.links).toHaveLength(1);
});

it('shares socket recovery and keeps both clients paired without replaying requests', async () => {
  const a = start(), b = start();
  const link = await pair();
  link.mode('direct');
  const pending = b.client.request('request', { operation: 'send', threadId: 'thread' });
  Socket.all[0].onclose?.({ code: 1006 });
  a.client.retryNow(); b.client.retryNow();
  await tick();
  expect(Socket.all).toHaveLength(2);
  const next = Socket.all[1]; next.onopen?.();
  expect(JSON.parse(next.send.mock.calls[0][0]).resume.sessionId).toBe('session');
  next.receive({ type: 'resumed', ...session }); await tick();
  expect(wire.links).toHaveLength(1);
  expect(wire.send).toHaveBeenCalledOnce();
  expect(a.handlers.ready).toHaveBeenCalledOnce();
  expect(b.handlers.ready).toHaveBeenCalledOnce();
  reply(sent()[0], 'ok');
  await expect(pending).resolves.toBe('ok');
});

it('cancels only the departing waiter and releases a late resource on the original session', async () => {
  const a = start(), b = start();
  const link = await pair();
  link.mode('direct');
  const first = expect(a.client.request('connect', chatHandshake)).rejects.toThrow();
  const second = b.client.request('connect', chatHandshake);
  const open = expect(a.client.request('request', { operation: 'guiResourceOpen' })).rejects.toThrow();
  a.client.stop();
  await Promise.all([first, open]);
  expect(sent()).toHaveLength(2);
  reply(sent()[0], mappingHandshake); reply(sent()[1], 'late-resource');
  await expect(second).resolves.toEqual(mappingHandshake);
  expect(b.client.capabilitiesKnown).toBe(true);
  expect(sent()[2].body).toEqual({ operation: 'guiResourceClose', id: 'late-resource' });
  reply(sent()[2], null);
  expect(wire.close).not.toHaveBeenCalled();
});

it('releases only this client’s open handles and cancels pending bulk preparation on detach', async () => {
  const a = start(), b = start();
  const link = await pair();
  link.mode('direct');
  async function request(client: ChatConnection, body: object, data?: unknown) {
    const response = client.request('request', body);
    reply(sent().at(-1)!, data);
    await response;
  }
  await request(a.client, { operation: 'guiResourceOpen' }, 'already-closed');
  await request(a.client, { operation: 'guiResourceClose', id: 'already-closed' });
  await request(b.client, { operation: 'guiResourceOpen' }, 'stays-open');
  await request(a.client, { operation: 'guiFilePreviewOpen' }, { sessionId: 'preview' });
  await request(a.client, { operation: 'remoteDesktop', action: 'open', id: 'view' });
  await request(a.client, { operation: 'viewThread', threadId: 'thread' });
  await request(a.client, { operation: 'downloadOpen', transferId: 'task' }, { preparationId: 'zip' });
  await request(a.client, { operation: 'downloadOpen', transferId: 'task', preparationId: 'zip' }, { id: 'file' });
  const pending = a.client.request('request', {
    operation: 'fileBulk', action: 'open', transferId: 'task', epoch: 'a',
  });
  const cancelled = expect(pending).rejects.toThrow();
  wire.send.mockClear();
  a.client.stop();
  await cancelled;
  expect(sent().map(value => value.body)).toEqual([
    { operation: 'guiFilePreviewClose', id: 'preview' },
    { operation: 'remoteDesktop', action: 'close', id: 'view' },
    { operation: 'viewThread', threadId: null },
    { operation: 'fileClose', threadId: 'task', id: 'file' },
    { operation: 'fileBulk', action: 'cancel', transferId: 'task', epoch: 'a' },
  ]);
  for (const message of sent()) reply(message, null);
  await request(b.client, { operation: 'list' }, []);
  expect(wire.close).not.toHaveBeenCalled();
});

it('drops previous capabilities and ignores old replies and cleanup when a new pairing replaces the link', async () => {
  const a = start(), b = start();
  const first = await pair();
  first.mode('direct');
  a.client.setBulkSupport({ portStreamsV1: true, fileBulkV1: true });
  expect(b.client.capabilitiesKnown).toBe(true);
  const open = expect(a.client.request('request', { operation: 'guiResourceOpen' })).rejects.toThrow();
  const old = sent()[0];
  reply(old, 'old');
  first.mode('offline');
  expect(b.client.capabilitiesKnown).toBe(false);
  a.client.retryNow();
  const next = await pair();
  next.mode('relay');
  await open;
  expect(a.handlers.ready).toHaveBeenCalledTimes(2);
  expect(b.handlers.ready).toHaveBeenCalledTimes(2);
  expect(wire.send).toHaveBeenCalledOnce();
  first.message({ kind: 'response', id: old.id, data: 'late' });
  expect(wire.send).toHaveBeenCalledOnce();
  first.message({ kind: 'event', event: 'old-session' });
  first.error('late error');
  first.mode('offline');
  expect(a.handlers.mode).toHaveBeenLastCalledWith('relay');
  expect(b.handlers.event).not.toHaveBeenCalled();
  expect(b.handlers.error).not.toHaveBeenCalled();
  const current = a.client.request('request', { operation: 'list' });
  reply(sent()[1], 'current');
  await expect(current).resolves.toBe('current');
});

it('isolates RPC limits and faulty event callbacks across clients', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const a = start({ event: () => { throw new Error('consumer failed'); } }), b = start();
  const link = await pair();
  link.mode('direct');
  const full = Array.from({ length: RPC_CAPACITY }, () => a.client.request('request', { operation: 'list' }));
  await expect(a.client.request('request', { operation: 'list' })).rejects.toThrow();
  expect(sent()).toHaveLength(RPC_CAPACITY);
  const other = b.client.request('request', { operation: 'list' });
  expect(wire.links).toHaveLength(1);
  reply(sent()[0], 1);
  const next = a.client.request('request', { operation: 'viewThread', threadId: 'next' });
  expect(sent()).toHaveLength(RPC_CAPACITY + 2);
  link.message({ kind: 'event', event: 'delivered' });
  expect(b.handlers.event).toHaveBeenCalledWith('delivered');
  expect(warning).toHaveBeenCalledOnce();
  warning.mockRestore();
  for (const message of sent().slice(1)) reply(message, 1);
  await expect(other).resolves.toBe(1);
  await expect(next).resolves.toBe(1);
  await expect(Promise.all(full)).resolves.toHaveLength(RPC_CAPACITY);
});

it('does not cache unversioned stream capabilities and permits a fresh handshake', async () => {
  const clients = new SessionClients();
  clients.paired('session', wire.send);
  const invalid = clients.connect();
  clients.receive({ kind: 'response', id: sent()[0].id, data: { portStreamsV1: true, fileBulkV1: true } });
  await expect(invalid).rejects.toThrow(CONNECTION_ERRORS.incompatible);
  expect(clients.negotiated).toBe(false);
  const retry = clients.connect();
  clients.receive({ kind: 'response', id: sent()[1].id, data: mappingHandshake });
  await retry;
  expect(clients.portStreams).toBe(true);
  expect(clients.fileBulk).toBe(false);
  clients.disconnected();
});

it('keeps chat initialization available even when stream control is saturated', async () => {
  const clients = new SessionClients();
  clients.paired('session', wire.send);
  const streams = Array.from({ length: RPC_CAPACITY }, () =>
    clients.streamRequest({ operation: 'guiResourceStream', action: 'close' }));
  await expect(clients.streamRequest({ operation: 'guiResourceStream', action: 'open' })).rejects.toThrow();
  const greeting = clients.connect();
  const requests = sent();
  expect(requests).toHaveLength(RPC_CAPACITY + 1);
  for (const { id, method } of requests.reverse()) {
    clients.receive({ kind: 'response', id, data: method === 'connect' ? basicChatHandshake : method });
  }
  await expect(greeting).resolves.toEqual(basicChatHandshake);
  await expect(Promise.all(streams)).resolves.toEqual(Array(RPC_CAPACITY).fill('request'));
  clients.disconnected();
  expect(vi.getTimerCount()).toBe(0);
});

it('never shares across account, server, device, login scope or opt-out', async () => {
  start(); start();
  start({ reuse: { ...reuse, account: 'other' } });
  start({ reuse: { ...reuse, baseUrl: 'https://other.invalid' } });
  start({ deviceId: 'other' });
  start({ reuse: { ...reuse, scope: {} } });
  start({ reuse: undefined }); start({ reuse: undefined });
  await tick();
  expect(Socket.all).toHaveLength(7);
});

it('shares host verification, fails closed and confirms against the verifier that saw the changed key', async () => {
  const verifyHostKey = Object.assign(vi.fn(async () => { throw new HostIdentityError('changed'); }),
    { confirm: vi.fn(async () => {}) });
  const mapping = start({ verifyHostKey }), chat = start();
  await pair();
  Socket.all[0].receive({ type: 'signal', sessionId: 'session', payload: { kind: 'key', key: 'invalid' } });
  await tick();
  expect(wire.accept).not.toHaveBeenCalled();
  expect(mapping.handlers.error).toHaveBeenCalledWith('changed');
  expect(chat.handlers.error).toHaveBeenCalledWith('changed');
  await chat.client.confirmHostIdentity('fingerprint');
  expect(verifyHostKey.confirm).toHaveBeenCalledWith('fingerprint');
  expect(vi.getTimerCount()).toBe(0);
});
