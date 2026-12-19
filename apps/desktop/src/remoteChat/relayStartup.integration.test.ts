// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatConnection } from '../../../../shared/remote-chat/client/connection';
import type { ChatSocket } from '../../../../shared/remote-chat/client/socket';
import { chatHandshake } from '../../../../shared/remote-chat/handshake';
import { basicChatHandshake } from '../../../../shared/remote-chat/testing/handshake';
import type { PeerFactory, RpcRequest, Signal } from '../../../../shared/remote-chat/protocol';
import type { HostTransportEvent } from './nativeTransport';
import { ChatHost } from './host';

const wire = vi.hoisted(() => ({
  host: undefined as ((event: HostTransportEvent) => void) | undefined,
  send: vi.fn<(message: object) => void>(), reconnect: vi.fn(), execute: vi.fn(async (request: RpcRequest) =>
    ({ kind: 'response', id: request.id, data: request.method === 'connect' ? basicChatHandshake : request.method })),
}));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { subscribe: async () => vi.fn() } }));
vi.mock('../../../../shared/conversation/webEvents', () => ({ subscribeGuiEvent: async () => vi.fn() }));
vi.mock('./operations', () => ({ ChatOperations: class {
  release = vi.fn(); execute = wire.execute; attachMappingStreams = vi.fn();
  desktop = { register: vi.fn(), diagnose: vi.fn(), nativeMedia: vi.fn() };
} }));
vi.mock('./nativeTransport', () => ({ NativeChatTransport: class {
  ready = true; bufferedAmount = 0;
  constructor(receive: (event: HostTransportEvent) => void) { wire.host = receive; }
  send = wire.send; forgetSession = vi.fn(); reconnect = wire.reconnect; close = vi.fn();
} }));
const hostPeer = vi.hoisted(() => vi.fn<PeerFactory>());
vi.mock('./peer', () => ({ createDesktopPeer: hostPeer }));

const session = { sessionId: 'session', transportVersion: 2, resumeToken: 'ab'.repeat(32),
  iceServers: [], expiresAt: 500_000 };
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const pause = () => {
  let resume!: () => void;
  const wait = new Promise<void>(resolve => { resume = resolve; });
  return { wait, resume };
};
const receiveHost = (message: object) => wire.host!({ generation: 1, type: 'message', data: JSON.stringify(message) });
const sdp = (type: 'offer' | 'answer') => ({ type: 'signal', sessionId: session.sessionId,
  payload: { kind: 'sdp', type, sdp: 'test' } });

/** The coordinator forwards encrypted traffic unchanged. Only the RTC adapters and the RPC operation are stubbed. */
function pair(stall?: 'host' | 'client' | 'verification') {
  const gate = pause();
  const accept = (side: string) => vi.fn(async (_signal: Signal) => {
    if (stall === side) await gate.wait;
  });
  const hostAccept = accept('host'), clientAccept = accept('client');
  hostPeer.mockImplementation(() => ({ offer: vi.fn(), accept: hostAccept, close: vi.fn() }));
  const connected = vi.fn(), ready = vi.fn(), error = vi.fn(), mode = vi.fn();
  const host = new ChatHost(connected);
  const toClient = (message: object) => socket.onmessage?.({ data: JSON.stringify(message) });
  wire.send.mockImplementation(toClient);
  const send = vi.fn((data: string) => {
    const message = JSON.parse(data);
    if (message.type !== 'authenticate') { receiveHost(message); return; }
    receiveHost({ type: 'peer-open', ...session, publicKey: message.publicKey });
    toClient({ type: 'paired', ...session });
    if (stall === 'host') receiveHost(sdp('offer'));
    if (stall === 'client') toClient(sdp('answer'));
  });
  const socket: ChatSocket = { readyState: 1, bufferedAmount: 0, onopen: null, onmessage: null, onclose: null,
    onerror: null, close: vi.fn(), send };
  const chat = new ChatConnection({
    deviceId: 'computer', managePolicyMode: false, ready, error, mode, event: vi.fn(),
    authorize: async () => ({ baseUrl: 'https://example.test', accessToken: 'fixture' }),
    randomBytes: size => crypto.getRandomValues(new Uint8Array(size)),
    createSocket: () => { queueMicrotask(() => socket.onopen?.()); return socket; },
    createPeer: () => ({ offer: vi.fn(), accept: clientAccept, close: vi.fn() }),
    verifyHostKey: async () => { if (stall === 'verification') await gate.wait; },
  });
  chat.start();
  return { chat, connected, ready, error, mode, hostAccept, clientAccept, send, toClient, resume: gate.resume,
    close() { gate.resume(); chat.stop(); host.close(); } };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); vi.clearAllMocks(); });
afterEach(() => { vi.useRealTimers(); });

it('logs the initial relay response once without requiring diagnostics or recording routine heartbeats', async () => {
  const f = pair();
  try {
    await tick(12_000);
    const rows = f.chat.attempts!.snapshot();
    expect(rows.filter(row => row.path === 'relay')).toMatchObject([
      { kind: 'connected' },
      { kind: 'available', addresses: [{ label: 'server', value: 'wss://example.test:443' }] },
      { kind: 'opening' },
    ]);
    expect(rows.find(row => row.path === 'direct')?.kind).toBe('connecting');
    expect(JSON.stringify(rows)).not.toContain('fixture');
  } finally { f.close(); }
});

it('can complete the first encrypted RPC without waiting for a timer on either endpoint', async () => {
  const f = pair();
  try {
    await tick();
    expect(f.mode).toHaveBeenLastCalledWith('relay');
    expect(f.connected).toHaveBeenLastCalledWith(true);
    expect(wire.send.mock.calls[0][0]).toMatchObject({ type: 'signal', payload: { kind: 'key' } });
    const pending = f.chat.request('connect', chatHandshake);
    await tick();
    expect(wire.execute).toHaveBeenCalledOnce();
    await expect(pending).resolves.toEqual(basicChatHandshake);
    expect(f.ready).toHaveBeenCalledOnce();
    expect(f.error).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it.each(['host', 'client'] as const)('keeps Relay responsive during a stalled %s SDP operation', async side => {
  const f = pair(side);
  try {
    await tick(1500);
    const accept = side === 'host' ? f.hostAccept : f.clientAccept;
    expect(accept).toHaveBeenCalledOnce();
    expect(f.mode).toHaveBeenLastCalledWith('relay');
    const pending = f.chat.request('request', { operation: 'list' });
    await tick(100);
    expect(wire.execute).toHaveBeenCalledOnce();
    await expect(pending).resolves.toBe('request');
    await tick(12_000);
    expect(f.ready).toHaveBeenCalledOnce();
    expect(wire.reconnect).not.toHaveBeenCalled();
    expect(f.error).not.toHaveBeenCalled();
  } finally { f.close(); }
});

it('does not send a relay packet until the host key is verified, then probes immediately', async () => {
  const f = pair('verification');
  try {
    await tick(300);
    expect(f.ready).not.toHaveBeenCalled();
    expect(f.send.mock.calls.some(([data]) => JSON.parse(data).type === 'relay')).toBe(false);
    f.resume();
    await tick();
    expect(f.mode).toHaveBeenLastCalledWith('relay');
    expect(f.ready).toHaveBeenCalledOnce();
  } finally { f.close(); }
});
