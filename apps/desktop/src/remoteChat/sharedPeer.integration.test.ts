import { randomBytes } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatConnection, type ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { ChatController } from '../../../../shared/remote-chat/client/controller';
import type { ChatSocket } from '../../../../shared/remote-chat/client/socket';
import { ChatLink } from '../../../../shared/remote-chat/link';
import { keyPair, SessionCipher } from '../../../../shared/remote-chat/cipher';
import { chatHandshake } from '../../../../shared/remote-chat/handshake';
import { mesh, stallNativePaths } from './sharedPeerTestNetwork';
import type { PeerFactory, RpcMessage, RpcRequest } from '../../../../shared/remote-chat/protocol';
import type { DirectPaths } from '../../../../shared/remote-chat/p2pSettings';
import { DEFAULT_CHAT_POLICY, getChatPolicy, setChatPolicy } from '../../../../shared/remote-chat/policy';
import { createMappingConnection } from '../../../../shared/port-mapping/connection';
import { MappingStreamMux, STREAM_MANIFEST, STREAM_OPERATION } from '../../../../shared/port-mapping/streamMux';
import type { MappingSocket } from '../../../../shared/port-mapping/socket';

const sessionId = 'test-session';
const capabilities = { protocolVersion: chatHandshake.protocolVersion, fileBulkV1: true, portStreamsV1: true,
  approvals: [] };
const peer = () => ({ offer: async () => {}, accept: async () => {}, close() {} });
const advance = (ms = 100) => vi.advanceTimersByTimeAsync(ms);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); vi.stubGlobal('WebSocket', { OPEN: 1 }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

class Computer {
  readonly requests: RpcRequest[] = [];
  readonly streams = new Map<string, MappingSocket>();
  private mux?: Promise<MappingStreamMux>;
  link!: ChatLink;

  receive = (message: RpcMessage) => {
    if (message.kind !== 'request') return;
    this.requests.push(message);
    void this.execute(message).then(
      data => this.link.send({ kind: 'response', id: message.id, data }),
      error => this.link.send({ kind: 'response', id: message.id, error: String(error) }),
    );
  };

  private async execute(request: RpcRequest) {
    if (request.method === 'connect') return capabilities;
    const input = request.body as { operation: string; id: string; action: string; transferId: string; epoch: string };
    if (input.operation === 'guiResourceOpen') return 'resource';
    if (input.operation === 'list') return { data: [], nextCursor: null };
    if (input.operation === 'queueRead') return { revision: 0, threads: {} };
    if (input.operation !== STREAM_OPERATION) return input.operation;
    if (input.action === 'close') { this.streams.get(input.id)?.close(); return; }
    const identity = { transferId: input.transferId, epoch: input.epoch };
    this.mux ??= Promise.resolve(this.link.createBulkCipher({ ...identity, manifestId: STREAM_MANIFEST }))
      .then(cipher => new MappingStreamMux({ transport: this.link.bulk!, identity, cipher }));
    const mux = await this.mux;
    this.streams.set(input.id, mux.open(input.id, () => this.streams.delete(input.id)));
    return { id: input.id };
  }
}

function fixture(directPaths?: DirectPaths, parallelP2p = true) {
  const network = mesh(), host = new Computer();
  const bulkFailure = vi.fn();
  const nativeTraversal = { secret: 'ab'.repeat(32), servers: [], stunServers: [], expiresAt: 500_000 };
  const createPeer = vi.fn<PeerFactory>(peer), error = vi.fn(), mode = vi.fn();
  const reuse = { scope: {}, baseUrl: 'https://test.invalid', account: 'user' };
  const common = { iceServers: [], createPeer, binaryBulk: true, createNativePath: network.open };
  const receive = (frame: object) => socket.onmessage?.({ data: JSON.stringify(frame) });
  const sendBulk = vi.fn(async (_session: string, records: readonly Uint8Array[]) => {
    for (const record of records) host.link.bulk!.receive(record, 'relay');
  });
  const pair = (publicKey: string) => {
    const keys = keyPair(randomBytes);
    host.link = new ChatLink({ ...common, sessionId, desktop: true, publicKey, secret: keys.secret, directPaths,
      transportVersion: 2, parallelP2p, startOnRelay: true, nativeTraversal, mode: vi.fn(), error,
      message: host.receive, relayBuffered: () => 0,
      signal: receive, bulkRelay: { available: () => true,
        send: async bytes => { socket.onbulk?.(sessionId, bytes); } } });
    receive({ type: 'paired', sessionId, transportVersion: 2, resumeToken: 'proof',
      expiresAt: nativeTraversal.expiresAt, nativeTraversal, iceServers: [] });
    receive({ type: 'signal', sessionId, payload: { kind: 'key', key: keys.publicKey } });
    host.link.enableRelay();
  };
  const socket: ChatSocket = { readyState: 1, bufferedAmount: 0, bulkAvailable: true, sendBulk,
    onopen: null, onmessage: null, onclose: null, onerror: null, close: vi.fn(),
    send: text => {
      const frame = JSON.parse(text);
      if (frame.type === 'authenticate') pair(frame.publicKey);
      if (frame.type === 'relay') host.link.receive(frame.payload);
    } };
  const createSocket = vi.fn(() => { queueMicrotask(() => socket.onopen?.()); return socket; });
  const connect = (events: ConnectionEvents) => new ChatConnection({ ...common, ...events,
    loadDirectPaths: directPaths ? async () => directPaths : undefined,
    deviceId: 'computer', reuse, randomBytes, createSocket, bulkFailure, managePolicyMode: false,
    authorize: async () => ({ baseUrl: reuse.baseUrl, accessToken: 'fixture' }) });
  const chat = connect({ event: vi.fn(), mode, error, ready: () => { void chat.request('connect', chatHandshake); } });
  const mapping = createMappingConnection(connect);
  return { host, network, chat, mapping, connect, mode, error, createPeer, createSocket, sendBulk, bulkFailure,
    nativeTraversal, receive,
    close() { mapping.stop(); chat.stop(); host.link?.close(); } };
}

it('keeps chat usable via relay without starting disabled paths during connection or recovery', async () => {
  const f = fixture({ webRtc: false, easyTier: false });
  try {
    f.chat.start();
    await advance(0);
    expect(f.mode).toHaveBeenLastCalledWith('relay');
    await advance(65_000);
    const reply = f.chat.request('request', { operation: 'list' });
    await advance();
    await expect(reply).resolves.toEqual({ data: [], nextCursor: null });
    expect(f.createPeer).not.toHaveBeenCalled();
    expect(f.network.open).not.toHaveBeenCalled();
    expect(f.error).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it('keeps EasyTier and relay history across a loss of direct connectivity without endpoint data', async () => {
  const f = fixture({ webRtc: false, easyTier: true });
  try {
    f.chat.start();
    await advance(6_000);
    expect(f.mode).toHaveBeenLastCalledWith('direct');
    f.network.online(false);
    await advance(5_000);
    expect(f.mode).toHaveBeenLastCalledWith('relay');
    const rows = f.chat.attempts!.snapshot();
    expect(rows.filter(row => row.path === 'direct')).toMatchObject([
      { kind: 'interrupted', transport: 'mesh', addresses: [] },
      { kind: 'switched', transport: 'mesh', addresses: [] },
      { kind: 'connecting', transport: 'mesh', addresses: [] },
      { kind: 'available', transport: 'mesh', addresses: [] },
      { kind: 'connecting', transport: 'mesh', addresses: [] },
    ]);
    expect(rows.filter(row => row.path === 'relay').every(row => row.transport === 'websocket')).toBe(true);
    expect(f.createPeer).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it.each(['close', 'timeout'])('logs the legacy EasyTier to WebRTC switch after %s', async reason => {
  const f = fixture(undefined, false), rtc = mesh();
  rtc.online(false);
  for (const desktop of [true, false]) {
    f.createPeer.mockImplementationOnce(options => {
      options.channel(rtc.open({ sessionId, desktop, config: f.nativeTraversal }));
      return peer();
    });
  }
  try {
    f.chat.start();
    await advance(6_000);
    expect(f.mode).toHaveBeenLastCalledWith('direct');
    const modeChanges = f.mode.mock.calls.length;
    rtc.online(true);
    await advance(2_000);
    if (reason === 'close') f.network.disconnect();
    else f.network.online(false);
    await advance(8_000);
    expect(f.mode).toHaveBeenLastCalledWith('direct');
    const rows = f.chat.attempts!.snapshot();
    const switches = rows.filter(row => row.kind === 'switched').map(row => row.transport);
    if (reason === 'close') {
      expect(f.mode).toHaveBeenCalledTimes(modeChanges);
      expect(switches).toEqual(['rtc', 'mesh']);
    } else {
      expect(switches).toEqual(['rtc', 'websocket', 'mesh']);
      expect(rows.find(row => row.kind === 'interrupted')?.transport).toBe('mesh');
    }
    expect(f.error).not.toHaveBeenCalled();
  } finally { f.close(); }
});

function dualRtc() {
  const f = fixture(), rtc = mesh();
  f.network.online(false);
  for (const secondary of [false, true]) for (const desktop of [true, false]) {
    f.createPeer.mockImplementationOnce(options => {
      const channel = rtc.open({ sessionId, desktop, secondary, config: f.nativeTraversal });
      options.channel(channel);
      return { ...peer(), close: channel.close };
    });
  }
  const paths = () => f.chat.attempts!.directPaths!().map(path => [path.state, path.transport]);
  return { ...f, paths, rtc };
}

it.each(['connecting', 'open'] as const)('replaces stale %s EasyTier paths after both established RTC lanes disappear',
  async readyState => {
    const f = dualRtc();
    try {
      f.chat.start();
      await advance(6_000);
      expect(f.paths()).toEqual([['connected', 'rtc'], ['connected', 'rtc']]);
      const close = stallNativePaths(f.network, readyState);
      f.rtc.online(false);
      f.network.online(true);
      await advance(5_000);
      expect(f.network.open).toHaveBeenCalledTimes(6);
      expect(f.mode).toHaveBeenLastCalledWith('relay');
      expect(f.paths()).toEqual([['retry', 'both'], ['retry', 'both']]);
      const pending = f.chat.request('request', { operation: 'list' });
      await advance();
      await expect(pending).resolves.toEqual({ data: [], nextCursor: null });
      expect(close).not.toHaveBeenCalled();
      await advance(getChatPolicy().p2pNegotiationTimeoutSeconds * 1000 + 6_000);
      expect(close).toHaveBeenCalledTimes(4);
      expect(f.paths()).toEqual([['connected', 'mesh'], ['connected', 'mesh']]);
      expect(f.mode).toHaveBeenLastCalledWith('direct');
      expect(f.host.link.directTransport).toBe('mesh');
      expect(f.chat.downloadsBulk.path()).toBe('direct');
      const recovered = f.chat.request('request', { operation: 'list' });
      await advance();
      await expect(recovered).resolves.toEqual({ data: [], nextCursor: null });
      expect(f.host.requests.filter(request => request.method === 'connect')).toHaveLength(1);
      expect(f.host.requests.filter(request => request.method === 'request')).toHaveLength(2);
      expect(f.createSocket).toHaveBeenCalledOnce();
      expect(f.error).not.toHaveBeenCalled();
    } finally { f.close(); }
  });

it('resumes both paths with a renewed grant when a network change also interrupts signaling', async () => {
  const f = dualRtc();
  try {
    f.chat.start();
    await advance(6_000);
    expect(f.paths()).toEqual([['connected', 'rtc'], ['connected', 'rtc']]);
    const close = stallNativePaths(f.network, 'connecting');
    f.host.link.renew(f.nativeTraversal.expiresAt);
    f.host.link.setRelayAvailable(false);
    f.receive({ type: 'peer-offline', sessionId });
    f.rtc.online(false);
    await advance(65_000);
    expect(f.paths()).toEqual([['retry', 'both'], ['retry', 'both']]);
    expect(f.mode).toHaveBeenLastCalledWith('connecting');
    expect(close).not.toHaveBeenCalled();
    const expiresAt = 600_000;
    f.network.online(true);
    f.host.link.renew(expiresAt);
    f.host.link.setRelayAvailable(true);
    f.receive({ type: 'resumed', sessionId, expiresAt });
    await advance(8_000);
    expect(close).toHaveBeenCalledTimes(4);
    expect(f.network.open.mock.calls.slice(-4).map(([{ config }]) => config.expiresAt))
      .toEqual([expiresAt, expiresAt, expiresAt, expiresAt]);
    expect(f.paths()).toEqual([['connected', 'mesh'], ['connected', 'mesh']]);
    expect(f.mode).toHaveBeenLastCalledWith('direct');
    expect(f.createSocket).toHaveBeenCalledOnce();
    expect(f.error).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it.each(['both', 'desktop', 'mobile'] as const)('recovers when RTC only carries raw probes from %s', async from => {
  const f = dualRtc();
  try {
    f.chat.start();
    await advance(6_000);
    expect(f.paths()).toEqual([['connected', 'rtc'], ['connected', 'rtc']]);
    f.rtc.dropData(from);
    f.network.online(true);
    await advance(10_000);
    expect(f.paths()).toEqual([['connected', 'mesh'], ['connected', 'mesh']]);
    expect(f.host.link.directTransport).toBe('mesh');
    expect(f.mode).toHaveBeenLastCalledWith('direct');
    expect(f.createSocket).toHaveBeenCalledOnce();
    expect(f.error).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it.each(['desktop', 'mobile'] as const)('converges when mesh pongs from %s arrive one window late', async from => {
  const f = dualRtc();
  try {
    f.chat.start();
    await advance(6_000);
    expect(f.paths()).toEqual([['connected', 'rtc'], ['connected', 'rtc']]);
    setChatPolicy({ ...DEFAULT_CHAT_POLICY, p2pDisconnectGraceSeconds: 60 });
    f.rtc.dropData('both');
    f.network.delayPongs(from, 5_500);
    f.network.online(true);
    await advance(20_000);
    expect(f.paths()).toEqual([['connected', 'mesh'], ['connected', 'mesh']]);
    expect(f.mode).toHaveBeenLastCalledWith('direct');
    expect(f.error).not.toHaveBeenCalled();
  } finally { setChatPolicy(DEFAULT_CHAT_POLICY); f.close(); }
});

it('keeps the other lane when a second network change strands just one EasyTier path', async () => {
  const f = dualRtc();
  try {
    f.chat.start();
    await advance(6_000);
    f.rtc.online(false);
    f.network.online(true);
    await advance(10_000);
    expect(f.paths()).toEqual([['connected', 'mesh'], ['connected', 'mesh']]);
    f.network.open.mockClear();
    f.network.block(true);
    await advance(55_000);
    expect(f.paths()).toEqual([['connected', 'mesh'], ['retry', 'both']]);
    expect(f.network.open.mock.calls.map(([options]) => options.secondary)).toEqual([true, true]);
    expect(f.mode).toHaveBeenLastCalledWith('direct');
    f.network.unblock();
    await advance(5_000);
    expect(f.paths()).toEqual([['connected', 'mesh'], ['connected', 'mesh']]);
    expect(f.createSocket).toHaveBeenCalledOnce();
    expect(f.error).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it.each([false, true])('keeps a healthy mesh while only the failed lane races again, secondary=%s',
  async secondary => {
    const f = fixture();
    try {
      f.chat.start();
      await advance(6_000);
      const paths = () => f.chat.attempts?.directPaths?.();
      expect(paths()).toMatchObject([{ id: 1, state: 'connected', transport: 'mesh' },
        { id: 2, state: 'connected', transport: 'mesh' }]);
      expect(f.network.open.mock.calls.map(([options]) => options.secondary)).toEqual([false, false, true, true]);
      expect(f.createPeer).toHaveBeenCalledTimes(2);
      f.network.block(secondary);
      await advance(4_000);
      const lost = secondary ? 1 : 0;
      expect(paths()?.[lost].state).toBe('retry');
      expect(paths()?.[1 - lost].state).toBe('connected');
      expect(f.mode).toHaveBeenLastCalledWith('direct');
      expect(f.chat.downloadsBulk.path()).toBe('direct');
      expect(f.createPeer).toHaveBeenCalledTimes(4);
      const reply = f.chat.request('request', { operation: 'list' });
      await advance();
      await expect(reply).resolves.toEqual({ data: [], nextCursor: null });
      f.network.unblock();
      await advance(4_000);
      expect(paths()?.map(path => path.state)).toEqual(['connected', 'connected']);
      expect(f.createPeer).toHaveBeenCalledTimes(4);
      expect(f.createSocket).toHaveBeenCalledOnce();
      expect(f.error).not.toHaveBeenCalled();
    } finally { f.close(); }
  });

it('initializes chat and mapping together on relay before the first tick, then upgrades without resync', async () => {
  const f = fixture();
  const controller = new ChatController(f.connect);
  try {
    f.network.online(false);
    f.mapping.start();
    controller.start();
    await advance(0);
    expect(f.mapping.snapshot().ready).toBe(true);
    expect(controller.snapshot()).toMatchObject({ mode: 'relay', ready: true, connectionStage: 'ready' });
    f.network.online(true);
    await advance(5_000);
    expect(controller.snapshot()).toMatchObject({ mode: 'direct', ready: true });
    expect(f.host.requests.filter(request => request.method === 'connect')).toHaveLength(1);
    expect(f.host.requests.filter(request => (request.body as { operation: string }).operation === 'list'))
      .toHaveLength(1);
    expect(f.createSocket).toHaveBeenCalledOnce();
    expect(f.network.open).toHaveBeenCalledTimes(4);
  } finally { controller.stop(); f.close(); }
});

it('publishes the existing direct mapping route to chat state after synchronization and on recovery', async () => {
  const f = fixture();
  const controller = new ChatController(f.connect);
  try {
    f.mapping.start();
    await advance(6_000);
    expect(f.mapping.snapshot().ready).toBe(true);
    controller.start();
    expect(controller.snapshot().mode).toBe('direct');
    await advance(1_000);
    expect(controller.snapshot()).toMatchObject({ mode: 'direct', ready: true, connectionStage: 'ready' });
    f.network.online(false);
    await advance(5_000);
    expect(controller.snapshot()).toMatchObject({ mode: 'relay', ready: true });
    f.network.online(true);
    await advance(6_000);
    expect(controller.snapshot()).toMatchObject({ mode: 'direct', ready: true });
    expect(f.host.requests.filter(request => request.method === 'connect')).toHaveLength(2);
    expect(f.host.requests.filter(request => (request.body as { operation: string }).operation === 'list'))
      .toHaveLength(1);
    expect(f.createSocket).toHaveBeenCalledOnce();
    expect(f.network.open).toHaveBeenCalledTimes(4);
    f.mapping.stop();
    expect(controller.snapshot()).toMatchObject({ mode: 'direct', ready: true });
  } finally { controller.stop(); f.close(); }
});

it('shares two mesh connections for encrypted chat and port mapping and resumes the stream after fallback',
  async () => {
    const f = fixture();
    try {
      f.mapping.start(); f.chat.start(); await advance(6_000);
      expect(f.error).not.toHaveBeenCalled();
      expect(f.mode).toHaveBeenLastCalledWith('direct');
      expect(f.mapping.snapshot().ready).toBe(true);
      expect(f.chat.downloadsBulk.path()).toBe('direct');
      expect(f.host.requests.filter(request => request.method === 'connect')).toHaveLength(1);
      const target = 'http://127.0.0.1:8011';
      const pending = f.mapping.files.openResource(target).then(id => f.mapping.files.stream!(id, target));
      await advance();
      const stream = await pending;
      const remote = [...f.host.streams.values()][0];
      const data = randomBytes(1024);
      const chatReply = f.chat.request('request', { operation: 'list' });
      const sent = stream.write(data);
      await advance(); await sent;
      expect(Buffer.from((await remote.read()).data)).toEqual(data);
      await expect(chatReply).resolves.toEqual({ data: [], nextCursor: null });
      expect(f.network.direct).toHaveBeenCalled();
      expect(Buffer.from(f.network.direct.mock.calls[0][1]).includes(data)).toBe(false);
      expect(f.sendBulk).not.toHaveBeenCalled();
      f.network.online(false); await advance(5_000);
      expect(f.mode).toHaveBeenLastCalledWith('relay');
      expect(f.chat.downloadsBulk.path()).toBe('relay');
      const relayed = stream.write(Uint8Array.of(7)); await advance(); await relayed;
      expect((await remote.read()).data).toEqual(Uint8Array.of(7));
      expect(f.sendBulk).toHaveBeenCalled();
      f.network.online(true); await advance(6_000);
      expect(f.mode).toHaveBeenLastCalledWith('direct');
      f.chat.stop();
      const returned = remote.write(Uint8Array.of(8)); await advance(); await returned;
      expect((await stream.read()).data).toEqual(Uint8Array.of(8));
      expect(f.createSocket).toHaveBeenCalledOnce();
      expect(f.network.open).toHaveBeenCalledTimes(4); // Two engines on each endpoint.
      expect(f.createPeer).toHaveBeenCalledTimes(6); // Initial race, then two failed lanes race again.
      expect(f.error).not.toHaveBeenCalled();
    } finally { f.close(); }
  });

it('shares one stream cipher across mapping clients and closes only the departing client’s streams', async () => {
  const f = fixture();
  const second = createMappingConnection(f.connect);
  try {
    f.chat.start(); f.mapping.start(); second.start();
    await advance(6_000);
    const target = 'http://127.0.0.1:8011';
    const firstOpen = f.mapping.files.stream!('first', target);
    const secondOpen = second.files.stream!('second', target);
    await advance();
    const [first, remaining] = await Promise.all([firstOpen, secondOpen]);
    const requests = f.host.requests.map(request => request.body as {
      operation: string; id: string; resource: string; transferId: string; epoch: string;
    }).filter(input => input.operation === STREAM_OPERATION);
    expect(requests).toHaveLength(2);
    expect(requests[0].id).not.toBe(requests[1].id);
    expect(requests[0].transferId).toBe(requests[1].transferId);
    expect(requests[0].epoch).toBe(requests[1].epoch);
    f.mapping.stop(); await advance();
    await expect(first.read()).rejects.toThrow('closed');
    expect(f.host.streams.size).toBe(1);
    const sent = remaining.write(Uint8Array.of(3, 4)); await advance(); await sent;
    expect((await [...f.host.streams.values()][0].read()).data).toEqual(Uint8Array.of(3, 4));
    second.stop(); await advance();
    expect(f.host.streams.size).toBe(0);
    const reply = f.chat.request('request', { operation: 'list' });
    await advance(); await expect(reply).resolves.toEqual({ data: [], nextCursor: null });
    expect(f.createSocket).toHaveBeenCalledOnce();
  } finally { second.stop(); f.close(); }
});

it('frees only the departing client’s waiting download while a mapping keeps the direct link open', async () => {
  const f = fixture();
  try {
    f.mapping.start(); f.chat.start(); await advance(6_000);
    const transport = f.chat.downloadsBulk.transport()!;
    const transferId = crypto.randomUUID(), epoch = crypto.randomUUID();
    const opened = f.chat.request('request', { operation: 'fileBulk', action: 'open', transferId, epoch });
    await advance(); await opened;
    const failed = vi.fn(), other = vi.fn();
    const unlisten = transport.listen(transferId, { epoch, path: 'direct', record: vi.fn(), failed });
    const keep = transport.listen(crypto.randomUUID(), { epoch: crypto.randomUUID(), path: 'direct',
      record: vi.fn(), failed: other });
    f.chat.stop();
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'PATH_UNAVAILABLE' }));
    expect(f.bulkFailure).toHaveBeenCalledExactlyOnceWith(transferId, epoch, 'PATH_UNAVAILABLE');
    expect(other).not.toHaveBeenCalled();
    const resume = transport.listen(transferId, { epoch: crypto.randomUUID(), path: 'direct',
      record: vi.fn(), failed: vi.fn() });
    unlisten(); resume(); keep();
    await advance();
    expect(f.host.requests.at(-1)?.body).toEqual({ operation: 'fileBulk', action: 'cancel', transferId, epoch });
    expect(f.mapping.snapshot().ready).toBe(true);
    expect(transport.path).toBe('direct');
    expect(f.createSocket).toHaveBeenCalledOnce();
  } finally { f.close(); }
});

it('retains the separate file peer for an older authenticated endpoint without sharedBulkV1', async () => {
  const keys = keyPair(randomBytes), old = keyPair(randomBytes);
  const cipher = new SessionCipher({ sessionId, desktop: false, publicKey: keys.publicKey, secret: old.secret });
  const createPeer = vi.fn(peer);
  const host = new ChatLink({ sessionId, desktop: true, secret: keys.secret, publicKey: old.publicKey,
    binaryBulk: true, transportVersion: 2, iceServers: [], createPeer, mode: vi.fn(), message: vi.fn(),
    error: vi.fn(), signal: vi.fn(), relayBuffered: () => 0 });
  try {
    expect(createPeer).toHaveBeenCalledOnce();
    for (const id of [1, 2]) host.receive(cipher.encrypt(JSON.stringify({ kind: 'ping', id, fileConnectionV1: true })));
    expect(createPeer).toHaveBeenCalledTimes(2);
  } finally { host.close(); cipher.destroy(); }
});
