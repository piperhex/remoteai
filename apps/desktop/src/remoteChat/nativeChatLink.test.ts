import { afterEach, expect, it, vi } from 'vitest';
import { SessionCipher } from '../../../../shared/remote-chat/cipher';
import type { SessionCipherFactory } from '../../../../shared/remote-chat/nativeSessionCipher';
import { hotLinkHarness } from './hotLinkHarness';

const asynchronous: SessionCipherFactory = options => {
  // This test adapter exercises asynchronous protocol scheduling; fixed Web/Rust vectors test the real codec.
  const cipher = new SessionCipher(options);
  return { native: true, handle: Promise.resolve('test-native-session'),
    encrypt: async text => cipher.encrypt(text), decrypt: async payload => cipher.decrypt(payload),
    createBulkCipher: async context => cipher.createBulkCipher(context), destroy: () => cipher.destroy() };
};
let harness: ReturnType<typeof hotLinkHarness> | undefined;
afterEach(() => { harness?.close(); vi.useRealTimers(); });

async function stallNativeWrites() {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  let release!: () => void, stalled = false, peer = 'first';
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const native: SessionCipherFactory = options => {
    const cipher = asynchronous(options);
    return { ...cipher, sendDirect: async (target, text) => {
      if (stalled) await blocked;
      if (target.peer !== peer) throw new Error('Peer replaced');
      const payload = await cipher.encrypt(text);
      harness!.channels.pc.send(payload);
    } };
  };
  harness = hotLinkHarness({ nativeCipher: { pc: native }, wrapDirectChannel: channel => ({
    ...channel, get nativeChatTarget() { return { peer, channel: 'channel', envelopes: 0 }; },
  }) });
  await vi.advanceTimersByTimeAsync(4500);
  expect(harness.links.pc.connectionMode).toBe('direct');
  stalled = true;
  return { ...harness, resume: () => { stalled = false; release(); }, replace: () => { peer = 'second'; } };
}

it.each(['bytes', 'slots'])('reserves relay capacity when stalled native writes exhaust %s', async limit => {
  const { links, messages: received, resume, error } = await stallNativeWrites();
  const messages = limit === 'bytes'
    ? [{ kind: 'event' as const, event: 'a'.repeat(110_000) }]
    : Array.from({ length: 64 }, (_, index) => ({ kind: 'event' as const, event: { index } }));
  const sent = Promise.all(messages.map(message => links.pc.send(message)));
  try {
    await vi.advanceTimersByTimeAsync(50);
    expect(received.phone).toEqual([]);
    links.pc.fallback();
    await vi.advanceTimersByTimeAsync(300);
    expect(links.pc.connectionMode).toBe('relay');
    expect(received.phone).toHaveLength(messages.length);
    expect(received.phone).toEqual(messages);
  } finally {
    resume();
    await vi.advanceTimersByTimeAsync(4500);
    await sent;
  }
  expect(links.pc.connectionMode).toBe('direct');
  expect(received.phone).toEqual(messages);
  expect(error).not.toHaveBeenCalled();
});

it('keeps relay probes live after a full minute of stalled direct heartbeat writes', async () => {
  const { links, resume, error, reconnect } = await stallNativeWrites();
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    expect(links.pc.connectionMode).toBe('relay');
    expect(links.phone.connectionMode).toBe('relay');
    expect(reconnect).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  } finally { resume(); }
});

it('ignores a delayed send failure from a replaced RTC peer on the same multiplexer', async () => {
  const { links, messages, replace, resume, error } = await stallNativeWrites();
  const event = { kind: 'event' as const, event: 'pending' };
  await links.pc.send(event);
  replace();
  resume();
  await vi.advanceTimersByTimeAsync(1200);
  expect(links.pc.connectionMode).toBe('direct');
  expect(messages.phone).toEqual([event]);
  expect(error).not.toHaveBeenCalled();
});

it('interoperates with an existing synchronous client and recovers lost asynchronous data', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  harness = hotLinkHarness({ nativeCipher: { pc: asynchronous } });
  await vi.advanceTimersByTimeAsync(4500);
  expect(harness.modes.pc.at(-1)).toBe('direct');
  const message = { kind: 'response' as const, id: 'history', data: 'native history '.repeat(40_000) };
  harness.filter(packet => !(packet.side === 'pc' && packet.frame.kind === 'data' && packet.frame.sequence === 1));
  const sent = harness.links.pc.send(message);
  await vi.advanceTimersByTimeAsync(100);
  expect(harness.messages.phone).toEqual([]);
  harness.filter(() => true);
  await vi.advanceTimersByTimeAsync(3500); await sent;
  expect(harness.messages.phone).toEqual([message]);
  expect(harness.error).not.toHaveBeenCalled();
});

it('keeps native acknowledgements and heartbeats live across relay recovery', async () => {
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  harness = hotLinkHarness({ nativeCipher: { pc: asynchronous, phone: asynchronous } });
  harness.paths.direct = false;
  await vi.advanceTimersByTimeAsync(4500);
  const message = { kind: 'event' as const, event: { text: 'sync history' } };
  const sent = harness.links.pc.send(message);
  await vi.advanceTimersByTimeAsync(100); await sent;
  expect(harness.messages.phone).toEqual([message]);
  harness.paths.direct = true;
  await vi.advanceTimersByTimeAsync(5000);
  expect(harness.modes.pc.at(-1)).toBe('direct');
  expect(harness.error).not.toHaveBeenCalled();
});
