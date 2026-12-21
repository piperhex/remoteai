import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hotLinkHarness } from '../remoteChat/hotLinkHarness';

const relayDelay = 30;
const request = { kind: 'request' as const, method: 'request' as const, id: 'attachment:1',
  body: { protocol: 'lounge-attachment-v1', offset: 0, length: 3617 } };
let pair: ReturnType<typeof hotLinkHarness>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  pair = hotLinkHarness({ raceDirectOnStart: true, deferDirect: true, relayDelay });
  pair.restoreRelay();
});
afterEach(() => { pair.close(); vi.clearAllTimers(); vi.useRealTimers(); });

it('sends immediately when direct is verified first and does not switch back on a later relay pong', async () => {
  pair.openDirect();
  await vi.advanceTimersByTimeAsync(0);
  await pair.links.phone.send(request);
  await vi.advanceTimersByTimeAsync(2 * relayDelay);
  expect(pair.modes.phone).toEqual(['direct']);
  expect(pair.messages.pc).toEqual([request]);
});

it('sends on relay without waiting for ICE, then moves an unacknowledged image request to faster direct', async () => {
  await vi.advanceTimersByTimeAsync(2 * relayDelay);
  expect(pair.modes.phone).toEqual(['relay']);
  await pair.links.phone.send(request);
  await vi.advanceTimersByTimeAsync(1);
  expect(pair.packets.some(p => p.frame.kind === 'data' && p.path === 'relay')).toBe(true);
  pair.openDirect();
  await vi.advanceTimersByTimeAsync(0);
  expect(pair.modes.phone).toEqual(['relay', 'direct']);
  expect(pair.messages.pc).toEqual([request]);
  await vi.advanceTimersByTimeAsync(2 * relayDelay);
  expect(pair.messages.pc).toEqual([request]);
  expect(pair.error).not.toHaveBeenCalled();
});

it('keeps relay when the first direct probe is slower', async () => {
  await vi.advanceTimersByTimeAsync(2 * relayDelay);
  const delayed: Parameters<typeof pair.deliver>[0][] = [];
  pair.filter(packet => {
    if (packet.path !== 'direct') return true;
    delayed.push(packet); return false;
  });
  pair.openDirect();
  await vi.advanceTimersByTimeAsync(2 * relayDelay + 10);
  pair.filter(() => true);
  delayed.forEach(pair.deliver);
  await vi.advanceTimersByTimeAsync(0);
  expect(pair.packets.some(p => p.path === 'direct' && p.frame.kind === 'pong')).toBe(true);
  expect(pair.modes.phone).toEqual(['relay']);
  await pair.links.phone.send(request);
  await vi.advanceTimersByTimeAsync(relayDelay);
  expect(pair.messages.pc).toEqual([request]);
});

it('falls back during the first image and requires stability before promoting direct again', async () => {
  await vi.advanceTimersByTimeAsync(2 * relayDelay);
  pair.openDirect();
  await vi.advanceTimersByTimeAsync(0);
  expect(pair.links.phone.connectionMode).toBe('direct');
  pair.paths.direct = false;
  await pair.links.phone.send(request);
  pair.links.phone.fallback();
  await vi.advanceTimersByTimeAsync(2 * relayDelay);
  expect(pair.messages.pc).toEqual([request]);
  expect(pair.links.pc.connectionMode).toBe('relay');
  pair.paths.direct = true;
  await vi.advanceTimersByTimeAsync(1500);
  expect(pair.links.phone.connectionMode).toBe('relay');
  await vi.advanceTimersByTimeAsync(3000);
  expect(pair.links.phone.connectionMode).toBe('direct');
  expect(pair.messages.pc).toEqual([request]);
  expect(pair.error).not.toHaveBeenCalled();
});
