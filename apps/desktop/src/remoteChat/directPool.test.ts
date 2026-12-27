import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ConnectionAttempts } from '../../../../shared/remote-chat/connectionAttempts';
import { DirectPool, type DirectLane } from '../../../../shared/remote-chat/directPool';
import type { LinkOptions } from '../../../../shared/remote-chat/linkOptions';
import type { NativeChannel, NativePathOptions } from '../../../../shared/remote-chat/nativePath';
import { NativePackets } from '../../../../shared/remote-chat/nativePackets';
import { getChatPolicy } from '../../../../shared/remote-chat/policy';
import type { DirectTransport, PeerOptions } from '../../../../shared/remote-chat/protocol';

const pools: DirectPool[] = [];
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(10_000); });
afterEach(() => {
  for (const pool of pools.splice(0)) pool.close();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

function socket(port: number, answers: boolean) {
  const closed = new Set<() => void>();
  let receive: (text: string) => void = () => {};
  let state = 'open';
  return {
    get readyState() { return state; }, bufferedAmount: 0,
    nativeChatTarget: { peer: String(port), channel: 'chat', envelopes: 0 },
    connectionEndpoints: { local: { host: '192.168.1.5', port, protocol: 'udp' } },
    onMessage(listener) { receive = listener; }, onOpen() {}, onClose(listener) { closed.add(listener); },
    renew: vi.fn(),
    send(data) {
      const [kind, sequence] = JSON.parse(data);
      if (answers && kind === 'ping') queueMicrotask(() => receive(JSON.stringify(['pong', sequence])));
    },
    close: vi.fn(() => {
      if (state === 'closed') return;
      state = 'closed';
      closed.forEach(listener => listener());
    }),
  } satisfies NativeChannel;
}

async function fixture(winner: DirectTransport, options: Partial<LinkOptions> = {}, failSecond = false) {
  const attempts = new ConnectionAttempts();
  const events = { diagnostic: vi.fn(), signal: vi.fn(), probe: vi.fn(), receive: vi.fn(),
    lost: vi.fn(), routes: vi.fn() };
  const rtc: ReturnType<typeof socket>[] = [], native: ReturnType<typeof socket>[] = [];
  const accept = vi.fn(async () => {});
  const createPeer = vi.fn((options: PeerOptions) => {
    const channel = Object.assign(socket(5050 + rtc.length, winner === 'rtc' || rtc.length > 0),
      { directTransport: 'rtc' as const });
    rtc.push(channel);
    options.channel(channel);
    return { close: () => channel.close(), accept,
      offer: async () => options.signal({ kind: 'sdp', type: 'offer', sdp: 'local' }) };
  });
  const createNativePath = vi.fn(({ secondary }: NativePathOptions) => {
    if (failSecond && secondary) throw new Error('Failed to open second native socket');
    const channel = socket(6050 + native.length, winner === 'mesh' || native.length > 0);
    native.push(channel);
    return channel;
  });
  const pool = new DirectPool({ sessionId: 'test', desktop: false, iceServers: [], secret: new Uint8Array(32),
    nativeTraversal: { secret: 'ab'.repeat(32), stunServers: [], servers: [], expiresAt: 50_000 },
    createPeer, createNativePath, attempts, signal: vi.fn(), mode: vi.fn(), error: vi.fn(), message: vi.fn(),
    relayBuffered: () => 0, ...options }, events);
  pools.push(pool);
  pool.start();
  await vi.advanceTimersByTimeAsync(1);
  let sequence = 0;
  function confirm(lane: DirectLane) {
    const route = lane.observation.capture(lane.channel);
    expect(lane.confirm({ route, at: Date.now() - 12 }, ++sequence, undefined)).toBe(true);
    pool.publish();
  }
  async function agree() {
    confirm(pool.first);
    pool.negotiate({ dualP2pV1: true }, pool.first);
    pool.negotiate({ dualP2pV1: winner }, pool.first);
    await vi.advanceTimersByTimeAsync(1);
  }
  return { pool, createNativePath, createPeer, events, attempts, rtc, native, accept, confirm, agree };
}

it('requires an authenticated proposal and echo, tags the second offer and keeps a renewed lease', async () => {
  const { pool, createPeer, createNativePath, confirm, events, attempts, rtc, native } = await fixture('rtc');
  pool.renew(80_000);
  pool.negotiate({ dualP2pV1: true }, pool.first);
  expect(pool.capabilities()).toMatchObject({ dualP2pV1: true });
  confirm(pool.first);
  pool.negotiate({ dualP2pV1: true }, pool.first);
  expect(pool.capabilities()).toMatchObject({ dualP2pV1: 'rtc' });
  expect(createPeer).toHaveBeenCalledOnce();
  pool.negotiate({ dualP2pV1: 'rtc' }, pool.first);
  await vi.advanceTimersByTimeAsync(1);
  expect(createPeer).toHaveBeenCalledTimes(2);
  expect(events.signal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lane: 'parallel', kind: 'sdp' }));
  expect(createNativePath).toHaveBeenCalledOnce();
  expect(native[0].close).toHaveBeenCalledOnce();
  expect(attempts.directPaths().map(path => path.state)).toEqual(['connected', 'connecting']);
  confirm(pool.second);
  expect(attempts.directPaths().map(path => path.endpoints?.local?.port)).toEqual([5050, 5051]);
  expect([pool.next().id, pool.next().id]).toEqual([1, 2]);
  rtc[0].bufferedAmount = 200_000;
  expect([pool.next().id, pool.next().id]).toEqual([2, 2]);
  rtc[0].close();
  expect(createNativePath).toHaveBeenLastCalledWith(expect.objectContaining({ secondary: false,
    config: expect.objectContaining({ expiresAt: 80_000 }) }));
  expect(pool.next()).toBe(pool.second);
  expect(events.lost).toHaveBeenCalledOnce();
  expect(events.routes).toHaveBeenLastCalledWith(undefined, 'rtc');
});

it.each([{ directPaths: { webRtc: true, easyTier: false } }, { nativeTraversal: undefined },
  { createNativePath: undefined }])('only advertises WebRTC during recovery with %o', async options => {
  const { pool, agree, confirm, rtc, attempts, createNativePath } = await fixture('rtc', options);
  await agree();
  confirm(pool.second);
  expect(attempts.directPaths().map(path => path.state)).toEqual(['connected', 'connected']);
  rtc[0].close();
  rtc[1].close();
  pool.recover(false, true);
  expect(attempts.directPaths()).toEqual([
    { id: 1, state: 'retry', transport: 'rtc' }, { id: 2, state: 'retry', transport: 'rtc' },
  ]);
  expect(createNativePath).not.toHaveBeenCalled();
});

it('starts only a second EasyTier engine when mesh wins and retries both after it fails to start', async () => {
  const test = await fixture('mesh', {}, true);
  const { pool, createPeer, createNativePath, events, confirm } = test;
  pool.renew(80_000);
  await test.agree();
  expect(createPeer).toHaveBeenCalledOnce();
  expect(createNativePath).toHaveBeenLastCalledWith(expect.objectContaining({ secondary: true,
    config: expect.objectContaining({ expiresAt: 80_000 }) }));
  expect(events.signal).not.toHaveBeenCalled();
  pool.recover(true, true);
  expect(createPeer).toHaveBeenCalledTimes(2);
  expect(events.signal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ lane: 'parallel' }));
  await vi.advanceTimersByTimeAsync(1);
  confirm(pool.second);
  pool.negotiate({ dualP2pRetry: [0, 1] }, pool.second);
  expect(pool.second.retrying).toBe(false);
  expect(pool.first.channel?.directTransport).toBe('mesh');
  expect(pool.second.channel?.directTransport).toBe('rtc');
  pool.negotiate({ dualP2pRetry: [0, 1] }, pool.first);
  expect(pool.second.retrying).toBe(false);
  expect(test.native[0].close).not.toHaveBeenCalled();
});

it('queues an early offer on a negotiated mesh lane until the authenticated recovery notice arrives', async () => {
  const test = await fixture('mesh', { desktop: true });
  const { pool, accept, createPeer } = test;
  const signal = { lane: 'parallel', kind: 'sdp', type: 'offer', sdp: 'replacement' } as const;
  pool.accept(signal);
  const unknown = { ...signal, lane: 'unknown' };
  pool.accept(unknown);
  await test.agree();
  expect(createPeer).toHaveBeenCalledOnce();
  pool.accept(signal);
  expect(accept).not.toHaveBeenCalled();
  pool.negotiate({ dualP2pRetry: [0, 1] }, pool.first);
  expect(accept).toHaveBeenCalledExactlyOnceWith(signal);
  expect(createPeer).toHaveBeenCalledTimes(2);
  pool.negotiate({ dualP2pRetry: [0, 1] }, pool.first);
  expect(createPeer).toHaveBeenCalledTimes(2);
});

it('restores the race at the configured timeout and ignores stale replies from a replaced channel', async () => {
  const { pool, rtc, createNativePath, confirm, agree } = await fixture('rtc');
  await agree();
  const route = pool.second.observation.capture(pool.second.channel);
  vi.setSystemTime(Date.now() + getChatPolicy().p2pNegotiationTimeoutSeconds * 1000);
  confirm(pool.first);
  pool.recover(true, true);
  expect(createNativePath).toHaveBeenLastCalledWith(expect.objectContaining({ secondary: true }));
  expect(pool.first.retrying).toBe(false);
  expect(pool.second.retrying).toBe(true);
  rtc[1].close();
  expect(pool.second.confirm({ at: Date.now(), route }, 101, undefined)).toBe(false);
});

it('accounts for direct Rust writes before they appear in bufferedAmount', async () => {
  const { pool, agree, confirm } = await fixture('rtc');
  await agree();
  confirm(pool.second);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const packets = new NativePackets({ native: true, handle: Promise.resolve('handle'),
    encrypt: vi.fn(), decrypt: vi.fn(), sendDirect: () => blocked, createBulkCipher: vi.fn(), destroy: vi.fn(),
  }, vi.fn(), vi.fn());
  const target = pool.first.channel!.nativeChatTarget!;
  for (const key of ['a', 'b']) {
    expect(packets.send({ key, target, available: 512 * 1024, text: 'x'.repeat(8000),
      write: vi.fn(), compress: false })).toBe(true);
  }
  expect(packets.pendingBytes(target.peer)).toBeGreaterThan(48 * 1024);
  expect(pool.nextNative(packets)).toBe(pool.second);
  expect(pool.nextNative(packets)).toBe(pool.second);
  release();
  await vi.advanceTimersByTimeAsync(1);
  expect(packets.pendingBytes(target.peer)).toBe(0);
  expect(pool.nextNative(packets)).toBe(pool.first);
  packets.close();
});

it('uses the authenticated echo on standby when the first lane closes during negotiation', async () => {
  const { pool, confirm, createPeer, rtc, createNativePath, attempts } = await fixture('rtc');
  pool.negotiate({ dualP2pV1: 'rtc' });
  expect(createPeer).toHaveBeenCalledOnce();
  confirm(pool.first);
  pool.negotiate({ dualP2pV1: true }, pool.first);
  rtc[0].close();
  pool.negotiate({ dualP2pV1: 'rtc' });
  expect(createPeer).toHaveBeenCalledTimes(2);
  expect(createNativePath).toHaveBeenCalledOnce();
  expect(pool.capabilities().dualP2pRetry).toEqual([1, 0]);
  await vi.advanceTimersByTimeAsync(1);
  confirm(pool.second);
  expect(attempts.directPaths().map(path => path.state)).toEqual(['retry', 'connected']);
});

it('recovers when the host loses the first lane before its own first pong', async () => {
  const { pool, rtc, createNativePath } = await fixture('rtc', { desktop: true });
  pool.negotiate({ dualP2pV1: 'rtc' }, pool.first);
  rtc[0].close();
  expect(createNativePath).toHaveBeenCalledTimes(2);
  expect(pool.capabilities().dualP2pRetry).toEqual([1, 0]);
  pool.negotiate({ dualP2pRetry: [1, Number.MAX_SAFE_INTEGER] }, pool.first);
  expect(pool.second.retrying).toBe(false);
});

it('rejects a delayed probe after the same multiplexer switched protocols', async () => {
  const { pool, rtc, agree } = await fixture('rtc');
  await agree();
  const lane = pool.first, route = lane.observation.capture(lane.channel);
  rtc[0].close();
  await vi.advanceTimersByTimeAsync(1);
  expect(lane.channel?.directTransport).toBe('mesh');
  expect(lane.confirm({ route, at: Date.now() - 1 }, 50, undefined)).toBe(false);
  expect(lane.healthy).toBe(false);
});

it('preserves initial discovery and refreshes a stalled single lane after an established path fails', async () => {
  const { pool, confirm, createNativePath, native, attempts } = await fixture('mesh',
    { parallelP2p: false, directPaths: { easyTier: true, webRtc: false } });
  const timeout = getChatPolicy().p2pNegotiationTimeoutSeconds * 1000;
  pool.renew(200_000);
  pool.recover(false, true);
  await vi.advanceTimersByTimeAsync(timeout);
  pool.recover(false, true);
  expect(native[0].close).not.toHaveBeenCalled();
  confirm(pool.first);
  pool.recover(true, true);
  await vi.advanceTimersByTimeAsync(3000);
  pool.recover(false, true);
  await vi.advanceTimersByTimeAsync(timeout);
  pool.recover(false, true);
  expect(native[0].close).toHaveBeenCalledOnce();
  pool.recover(false, true);
  expect(createNativePath).toHaveBeenCalledTimes(2);
  expect(attempts.directPaths()).toEqual([]);
});

it.each([{ parallelP2p: false }, { sharedBulk: false }])('keeps legacy peers single with %o', async options => {
  const { pool, agree, createPeer, attempts } = await fixture('rtc', options);
  await agree();
  expect(pool.capabilities()).toEqual({});
  expect(createPeer).toHaveBeenCalledOnce();
  expect(attempts.directPaths()).toEqual([]);
});
