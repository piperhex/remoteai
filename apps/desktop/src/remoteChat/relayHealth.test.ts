import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hotLinkHarness } from './hotLinkHarness';
import { DEFAULT_CHAT_POLICY, parseChatPolicy, setChatPolicy } from '../../../../shared/remote-chat/policy';

let harness: ReturnType<typeof hotLinkHarness>;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(100_000); });
afterEach(() => { harness?.close(); setChatPolicy(DEFAULT_CHAT_POLICY); vi.clearAllTimers(); vi.useRealTimers(); });

it('starts on relay, keeps it warm and signals one-sided direct loss without waiting for a timeout', async () => {
  harness = hotLinkHarness({ startOnRelay: true, relayDelay: 30 });
  harness.restoreRelay();
  await vi.advanceTimersByTimeAsync(60);
  expect(harness.modes.phone).toEqual(['relay']);
  await vi.advanceTimersByTimeAsync(4000);
  expect(harness.modes.phone).toEqual(['relay', 'direct']);
  const start = harness.packets.length;
  await vi.advanceTimersByTimeAsync(2500);
  for (const side of ['pc', 'phone']) {
    const standby = harness.packets.slice(start).filter(p => p.path === 'relay' && p.side === side);
    expect(standby.filter(p => p.frame.kind === 'ping').length).toBeGreaterThanOrEqual(2);
    expect(standby.some(p => p.frame.kind === 'data')).toBe(false);
  }
  harness.paths.direct = false;
  harness.links.phone.fallback();
  expect(harness.links.phone.connectionMode).toBe('relay');
  const event = { kind: 'event' as const, event: 'failover' };
  await harness.links.phone.send(event);
  await vi.advanceTimersByTimeAsync(30);
  expect(harness.links.pc.connectionMode).toBe('relay');
  expect(harness.messages.pc).toEqual([event]);
  expect(harness.packets.filter(p => p.frame.fallbackFor !== undefined).map(p => p.side)).toEqual(['phone']);
  expect(harness.reconnect).not.toHaveBeenCalled();
});

it('ignores a delayed fallback notice after a newer direct round trip has succeeded', async () => {
  harness = hotLinkHarness();
  await vi.advanceTimersByTimeAsync(4500);
  const pending: Parameters<typeof harness.deliver>[0][] = [];
  harness.filter(packet => {
    if (packet.frame.fallbackFor === undefined) return true;
    pending.push(packet); return false;
  });
  harness.links.phone.fallback();
  expect(pending).toHaveLength(1);
  expect(pending[0]).toMatchObject({ path: 'relay', side: 'phone', frame: { kind: 'ping' } });
  await vi.advanceTimersByTimeAsync(4500);
  expect(harness.links.phone.connectionMode).toBe('direct');
  harness.deliver(pending[0]);
  await vi.advanceTimersByTimeAsync(0);
  expect(harness.links.pc.connectionMode).toBe('direct');
  expect(harness.modes.pc.filter(mode => mode === 'direct')).toHaveLength(1);
  expect(pending).toHaveLength(1);
});

it.each(['quota', 'offline', 'silent'])('never strands a cold direct connection when relay is %s', async reason => {
  harness = hotLinkHarness({ startOnRelay: true });
  harness.paths.relay = false;
  for (const link of Object.values(harness.links)) {
    if (reason === 'quota') link.setRelayQuotaBlocked(true);
    if (reason === 'offline') link.setRelayAvailable(false);
    if (reason === 'silent') link.enableRelay();
  }
  await vi.advanceTimersByTimeAsync(reason === 'silent' ? 250 : 0);
  expect(harness.modes.phone).toEqual(['direct']);
  expect(harness.modes.pc).toEqual(['direct']);
  expect(harness.reconnect).not.toHaveBeenCalled();
});

it.each(['phone', 'pc'] as const)('recovers a rejected %s standby write even without a socket close', async side => {
  harness = hotLinkHarness();
  await vi.advanceTimersByTimeAsync(4500);
  harness.rejectRelay[side] = true;
  await vi.advanceTimersByTimeAsync(2000);
  expect(harness.links[side].connectionMode).toBe('direct');
  // A viewer owns its socket. A transient failure on one host link must leave the shared socket alone.
  expect(harness.reconnect.mock.calls).toEqual(side === 'phone' ? [['phone']] : []);
  harness.rejectRelay[side] = false;
  if (side === 'phone') harness.links.phone.setRelayAvailable(true);
  await vi.advanceTimersByTimeAsync(1500);
  harness.paths.direct = false;
  harness.links[side].fallback();
  expect(harness.links[side].connectionMode).toBe('relay');
  expect(harness.modes[side]).not.toContain('offline');
});

it('ignores a delayed pong from the previous relay socket until the resumed socket is confirmed', async () => {
  harness = hotLinkHarness();
  await vi.advanceTimersByTimeAsync(4500);
  const pending: Parameters<typeof harness.deliver>[0][] = [];
  harness.filter(packet => {
    if (packet.side !== 'pc' || packet.path !== 'relay' || packet.frame.kind !== 'pong') return true;
    pending.push(packet); return false;
  });
  await vi.advanceTimersByTimeAsync(1000);
  harness.links.phone.setRelayAvailable(false);
  harness.links.phone.setRelayAvailable(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(pending).toHaveLength(2);
  harness.paths.direct = false;
  harness.links.phone.fallback();
  harness.deliver(pending[0]);
  expect(harness.links.phone.connectionMode).toBe('connecting');
  harness.deliver(pending[1]);
  expect(harness.links.phone.connectionMode).toBe('relay');
});

it('keeps relay connected through a four-second round trip while P2P is unavailable', async () => {
  harness = hotLinkHarness({ relayDelay: 2000 });
  harness.paths.direct = false;
  await vi.advanceTimersByTimeAsync(5000);
  expect(harness.links.phone.connectionMode).toBe('relay');
  const request = { kind: 'request' as const, id: 'slow-relay', method: 'connect' as const };
  const sent = harness.links.phone.send(request);
  await vi.advanceTimersByTimeAsync(20_000);
  await sent;
  expect(harness.messages.pc).toEqual([request]);
  expect(harness.reconnect).not.toHaveBeenCalled();
  expect(harness.error).not.toHaveBeenCalled();
  expect(harness.modes.phone).toEqual(['relay']);
});

it('keeps a relay session through a brief pause but reconnects a sustained black hole only once', async () => {
  harness = hotLinkHarness();
  harness.paths.direct = false;
  await vi.advanceTimersByTimeAsync(1500);
  harness.paths.relay = false;
  await vi.advanceTimersByTimeAsync(5000);
  expect(harness.links.phone.connectionMode).toBe('relay');
  expect(harness.reconnect).not.toHaveBeenCalled();
  harness.paths.relay = true;
  await vi.advanceTimersByTimeAsync(1500);
  expect(harness.links.phone.connectionMode).toBe('relay');
  harness.paths.relay = false;
  await vi.advanceTimersByTimeAsync(29_000);
  expect(harness.reconnect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(2000);
  expect(harness.reconnect).toHaveBeenCalledOnce(); // Only the viewer owns a per-session socket.
  harness.restoreRelay();
  await vi.advanceTimersByTimeAsync(1500);
  expect(harness.links.phone.connectionMode).toBe('relay');
  expect(harness.error).not.toHaveBeenCalled();
});

it('applies a changed relay timeout to existing sessions without overflowing timers', async () => {
  harness = hotLinkHarness();
  harness.paths.direct = false;
  await vi.advanceTimersByTimeAsync(1500);
  harness.paths.relay = false;
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, relayHeartbeatTimeoutSeconds: Number.MAX_SAFE_INTEGER });
  await vi.advanceTimersByTimeAsync(35_000);
  expect(harness.reconnect).not.toHaveBeenCalled();
  expect(harness.links.phone.connectionMode).toBe('relay');
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, relayHeartbeatTimeoutSeconds: 10 });
  await vi.advanceTimersByTimeAsync(250);
  expect(harness.reconnect).toHaveBeenCalledOnce();
  harness.restoreRelay();
  await vi.advanceTimersByTimeAsync(1500);
  expect(harness.links.phone.connectionMode).toBe('relay');
});

it('defaults older relay policies to 30 seconds and rejects invalid timeout settings', () => {
  const legacy: Record<string, unknown> = { ...DEFAULT_CHAT_POLICY };
  delete legacy.relayHeartbeatTimeoutSeconds;
  expect(parseChatPolicy(legacy).relayHeartbeatTimeoutSeconds).toBe(30);
  for (const value of [0, -1, 1.5, NaN, Infinity, '30', null]) {
    expect(() => parseChatPolicy({ ...DEFAULT_CHAT_POLICY, relayHeartbeatTimeoutSeconds: value })).toThrow();
  }
});

it('isolates a silent viewer and recovers while another relay chat keeps sending requests', async () => {
  harness = hotLinkHarness();
  const healthy = hotLinkHarness();
  harness.paths.direct = healthy.paths.direct = false;
  try {
    await vi.advanceTimersByTimeAsync(1500);
    harness.paths.relay = false;
    await vi.advanceTimersByTimeAsync(31_000);
    expect(harness.reconnect.mock.calls).toEqual([['phone']]);
    expect(healthy.reconnect).not.toHaveBeenCalled();
    const request = { kind: 'request' as const, id: 'unaffected', method: 'connect' as const };
    const pending = healthy.links.phone.send(request);
    await vi.advanceTimersByTimeAsync(1000);
    await pending;
    expect(healthy.messages.pc).toEqual([request]);
    expect(healthy.modes.pc).toEqual(['relay']);
    harness.paths.relay = true;
    harness.links.phone.enableRelay();
    await vi.advanceTimersByTimeAsync(1500);
    expect(harness.links.pc.connectionMode).toBe('relay');
    expect(harness.links.phone.connectionMode).toBe('relay');
    expect(harness.reconnect.mock.calls).toEqual([['phone']]);
  } finally { healthy.close(); }
});
