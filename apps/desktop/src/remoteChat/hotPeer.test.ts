import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HotPeer } from '../../../../shared/remote-chat/hotPeer';
import { ConnectionAttempts } from '../../../../shared/remote-chat/connectionAttempts';
import type { Channel, PeerOptions } from '../../../../shared/remote-chat/protocol';
import { DEFAULT_CHAT_POLICY, setChatPolicy } from '../../../../shared/remote-chat/policy';

const answer = { kind: 'sdp' as const, type: 'answer' as const, sdp: 'answer' };
const offer = { kind: 'sdp' as const, type: 'offer' as const, sdp: 'offer' };
const start = 100_000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(start); });
afterEach(() => { setChatPolicy(DEFAULT_CHAT_POLICY); vi.useRealTimers(); });
const at = (elapsed: number) => vi.setSystemTime(start + elapsed);

function harness(desktop = false, attempts?: ConnectionAttempts) {
  const createPeer = vi.fn((options: PeerOptions) => ({ options,
    offer: vi.fn(async (): Promise<void> => undefined),
    accept: vi.fn(async (): Promise<void> => undefined), close: vi.fn() }));
  const options = { desktop, iceServers: [], createPeer, attempts,
    signal: vi.fn(), channel: vi.fn(), disconnected: vi.fn() };
  const peer = new HotPeer(options);
  const current = () => createPeer.mock.results.at(-1)!.value;
  return { peer, current, ...options };
}

it('logs timeout and retry without diagnostics and rejects addresses from retired peers', () => {
  const attempts = new ConnectionAttempts();
  const { peer, current } = harness(false, attempts);
  const original = current().options;
  const candidate = { kind: 'found', side: 'remote',
    address: { host: '203.0.113.7', port: 31000, protocol: 'udp' } } as const;
  original.addressAttempt?.(candidate);
  at(45_000);
  peer.recover(false, true);
  original.addressAttempt?.(candidate);
  current().options.stateChanged?.('failed');
  peer.close();
  current().options.addressAttempt?.(candidate);
  expect(attempts.snapshot()).toMatchObject([
    { kind: 'negotiationFailed', addresses: [] },
    { kind: 'retry', addresses: [] },
    { kind: 'timeout', addresses: [{ label: 'remoteCandidate', value: '203.0.113.7:31000 · UDP' }] },
    { kind: 'found' }, { kind: 'connecting' },
  ]);
});

it('keeps a slow negotiation alive past the old ten-second restart deadline', async () => {
  const { peer, current, createPeer } = harness();
  await peer.offer();
  current().options.stateChanged?.('connecting');
  for (const elapsed of [10_000, 12_000, 30_000, 44_999]) {
    at(elapsed);
    peer.recover(false, true);
  }
  expect(createPeer).toHaveBeenCalledOnce();
  expect(current().close).not.toHaveBeenCalled();
  await peer.accept(answer);
  peer.recover(true, true);
  at(90_000);
  peer.recover(true, true);
  expect(createPeer).toHaveBeenCalledOnce();
  peer.close();
});

it('ignores retired signaling without replacing the current ICE negotiation', () => {
  const { peer, current, createPeer } = harness(true);
  const original = current();
  peer.accept(JSON.parse('{"kind":"tcp","generation":9,"candidates":[]}'));
  peer.accept(offer);
  expect(createPeer).toHaveBeenCalledOnce();
  expect(original.close).not.toHaveBeenCalled();
  expect(original.accept).toHaveBeenCalledExactlyOnceWith(offer);
  peer.close();
});

it('orders candidates within one attempt and lets a newer offer bypass a stuck peer', async () => {
  const { peer, current, disconnected } = harness(true);
  const original = current();
  let reject!: () => void;
  original.accept.mockReturnValueOnce(new Promise<void>((_, fail) => { reject = () => fail(new Error('closed')); }));
  const ice = { kind: 'ice' as const, candidate: 'test', sdpMid: null, sdpMLineIndex: 0 };
  peer.accept(offer);
  peer.accept(ice);
  expect(original.accept).toHaveBeenCalledExactlyOnceWith(offer);

  const next = { ...offer, generation: 1 };
  const candidate = { ...ice, generation: 1 };
  peer.accept(next);
  const replacement = current();
  peer.accept(candidate);
  expect(replacement.accept).toHaveBeenCalledExactlyOnceWith(next);
  reject();
  await vi.advanceTimersByTimeAsync(0);
  expect(original.accept).toHaveBeenCalledOnce();
  expect(original.close).toHaveBeenCalledOnce();
  expect(replacement.accept.mock.calls).toEqual([[next], [candidate]]);
  expect(disconnected).not.toHaveBeenCalled();
  peer.close();
});

it('bounds queued candidates per peer and drops pending work on close', async () => {
  const { peer, current } = harness();
  const adapter = current();
  const ice = { kind: 'ice' as const, candidate: 'test', sdpMid: null, sdpMLineIndex: 0 };
  for (let i = 0; i < 300; i++) peer.accept(ice);
  await vi.advanceTimersByTimeAsync(0);
  expect(adapter.accept).toHaveBeenCalledTimes(256);
  peer.accept(answer);
  peer.accept(ice);
  peer.close();
  await vi.advanceTimersByTimeAsync(0);
  expect(adapter.accept).toHaveBeenCalledTimes(257);
  expect(adapter.accept).toHaveBeenLastCalledWith(answer);
});

it('bounds a stalled negotiation and discards late signals from the replaced attempt', async () => {
  const { peer, current, createPeer, signal } = harness();
  const original = current();
  at(45_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  expect(original.close).toHaveBeenCalledOnce();
  expect(current().offer).toHaveBeenCalledOnce();
  await peer.accept({ ...answer, generation: 0 });
  original.options.signal(offer);
  expect(current().accept).not.toHaveBeenCalled();
  expect(signal).not.toHaveBeenCalled();
  current().options.signal(offer);
  expect(signal).toHaveBeenCalledWith({ ...offer, generation: 1 });
  peer.close();
});

it.each(['failed', 'closed'] as const)('retries a %s state before the full negotiation deadline', state => {
  const { peer, current, createPeer } = harness();
  current().options.stateChanged?.(state);
  at(9999);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledOnce();
  at(10_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  at(20_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  peer.close();
});

it('gives an established connection a fresh grace period after each transient outage', () => {
  const { peer, current, createPeer } = harness();
  peer.recover(true, true);
  at(120_000);
  current().options.stateChanged?.('disconnected');
  peer.recover(false, true);
  at(129_999);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledOnce();
  current().options.stateChanged?.('connected');
  peer.recover(true, true);
  at(200_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledOnce();
  at(210_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  peer.close();
});

it('does not restart without signaling and lets only the initiating client start recovery', async () => {
  const client = harness();
  const host = harness(true);
  at(60_000);
  client.peer.recover(false, false);
  host.peer.recover(false, true);
  expect(client.createPeer).toHaveBeenCalledOnce();
  expect(host.createPeer).toHaveBeenCalledOnce();
  client.peer.recover(false, true);
  expect(client.createPeer).toHaveBeenCalledTimes(2);
  await host.peer.accept({ ...offer, generation: 1 });
  expect(host.createPeer).toHaveBeenCalledTimes(2);
  expect(host.current().accept).toHaveBeenCalledWith({ ...offer, generation: 1 });
  client.peer.close();
  host.peer.close();
  at(120_000);
  client.peer.recover(false, true);
  expect(client.createPeer).toHaveBeenCalledTimes(2);
});

it('ignores late state changes and offer rejections from a replaced peer', async () => {
  const { peer, current, createPeer, disconnected } = harness();
  const original = current();
  let reject!: (error: Error) => void;
  original.offer.mockReturnValueOnce(new Promise<void>((_resolve, failed) => { reject = failed; }));
  const offered = peer.offer();
  at(45_000);
  peer.recover(false, true);
  original.options.stateChanged?.('failed');
  reject(new Error('Old offer closed'));
  await offered;
  at(55_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  expect(disconnected).not.toHaveBeenCalled();
  peer.close();
});

it('retries a rejected offer or a closed data channel as a terminal failure', async () => {
  const { peer, current, createPeer } = harness();
  current().offer.mockRejectedValueOnce(new Error('Offer failed'));
  await peer.offer();
  at(10_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  let closed = () => {};
  const channel: Channel = { readyState: 'open', bufferedAmount: 0,
    send() {}, close() {}, onOpen() {}, onMessage() {}, onClose(callback) { closed = callback; } };
  current().options.channel(channel);
  closed();
  at(20_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(3);
  peer.close();
});

it('applies live timeout and retry updates to an already running attempt', () => {
  const { peer, current, createPeer } = harness();
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, p2pNegotiationTimeoutSeconds: 90 });
  at(45_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledOnce();
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, p2pNegotiationTimeoutSeconds: 30, p2pRetryIntervalSeconds: 1 });
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  current().options.stateChanged?.('failed');
  at(46_000);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(3);
  peer.close();
});

it('spaces out repeated failed generations, respects longer policies and resets after a healthy probe', () => {
  const { peer, current, createPeer } = harness();
  const fail = () => current().options.stateChanged?.('failed');
  const recover = (ms: number) => { at(ms); peer.recover(false, true); };
  fail(); recover(10_000);
  fail(); recover(20_000);
  fail(); recover(30_000);
  expect(createPeer).toHaveBeenCalledTimes(3);
  recover(40_000);
  fail(); recover(60_000);
  expect(createPeer).toHaveBeenCalledTimes(4);
  recover(80_000);
  fail(); recover(120_000);
  expect(createPeer).toHaveBeenCalledTimes(5);
  recover(140_000);
  expect(createPeer).toHaveBeenCalledTimes(6);
  fail();
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, p2pRetryIntervalSeconds: 180 });
  recover(200_000);
  expect(createPeer).toHaveBeenCalledTimes(6);
  setChatPolicy(DEFAULT_CHAT_POLICY);
  recover(200_000);
  expect(createPeer).toHaveBeenCalledTimes(7);
  peer.recover(true, true);
  fail(); recover(210_000);
  expect(createPeer).toHaveBeenCalledTimes(8);
  peer.close();
});

it('accepts very large durations without timer overflow and applies a shorter recovery grace immediately', () => {
  const { peer, createPeer } = harness();
  const large = { ...DEFAULT_CHAT_POLICY, p2pNegotiationTimeoutSeconds: Number.MAX_SAFE_INTEGER,
    p2pRetryIntervalSeconds: Number.MAX_SAFE_INTEGER, p2pDisconnectGraceSeconds: Number.MAX_SAFE_INTEGER };
  setChatPolicy(large);
  at(2 ** 32);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledOnce();
  peer.recover(true, true);
  peer.recover(false, true);
  setChatPolicy({ ...large, p2pRetryIntervalSeconds: 1 });
  at(2 ** 33);
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledOnce();
  setChatPolicy({ ...large, p2pRetryIntervalSeconds: 1, p2pDisconnectGraceSeconds: 1 });
  peer.recover(false, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  peer.close();
});
