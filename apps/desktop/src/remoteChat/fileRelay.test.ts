import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileRelay } from '../../../../shared/remote-chat/fileRelay';
import { BulkTransport } from '../../../../shared/remote-chat/bulkTransport';
import type { ChatSocket } from '../../../../shared/remote-chat/client/socket';
import { hotLinkHarness } from './hotLinkHarness';

class Socket implements ChatSocket {
  readyState = 1; bufferedAmount = 0;
  onopen: ChatSocket['onopen'] = null; onclose: ChatSocket['onclose'] = null;
  onerror: ChatSocket['onerror'] = null; onmessage: ChatSocket['onmessage'] = null;
  onbulk: ChatSocket['onbulk'] = null;
  send = vi.fn((_data: string) => {});
  sendBulk = vi.fn(async (_id: string, _records: readonly Uint8Array[]) => {}); close = vi.fn();
  ready() { this.onmessage?.({ data: JSON.stringify({ type: 'file-relay-ready', sessionId: 'session' }) }); }
}
const relays: FileRelay[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(() => { relays.splice(0).forEach(relay => relay.close()); vi.useRealTimers(); });
function fixture() {
  const sockets: Socket[] = []; const urls: string[] = [];
  const fallback = { available: () => true, send: vi.fn(async () => {}) };
  const changed = vi.fn(), record = vi.fn();
  const relay = new FileRelay({ url: () => 'wss://cloud.test/api/device-chat', sessionId: 'session',
    createSocket: url => { urls.push(url); const socket = new Socket(); sockets.push(socket); return socket; },
    fallback, changed, record, quota: vi.fn() });
  relays.push(relay);
  relay.configure({ version: 1, ticket: 'capability' });
  sockets[0].onopen?.();
  return { relay, sockets, urls, fallback, changed, record };
}
it('authenticates only the file capability and never falls back while its dedicated socket is connecting', async () => {
  const test = fixture();
  expect(test.urls).toEqual(['wss://cloud.test/api/device-chat?channel=file']);
  expect(JSON.parse(test.sockets[0].send.mock.calls[0][0])).toEqual({ type: 'file-relay-authenticate',
    sessionId: 'session', ticket: 'capability' });
  expect(test.relay.available()).toBe(false);
  await expect(test.relay.send(Uint8Array.of(1))).rejects.toMatchObject({ code: 'PATH_UNAVAILABLE' });
  expect(test.fallback.send).not.toHaveBeenCalled();
  test.sockets[0].ready(); await test.relay.send(Uint8Array.of(1));
  expect(test.sockets[0].sendBulk).toHaveBeenCalledWith('session', [Uint8Array.of(1)]);
});
it('recovers only the file socket and fences stale callbacks after ticket rotation', async () => {
  const test = fixture(), old = test.sockets[0];
  old.ready(); const stale = old.onbulk, staleClose = old.onclose;
  test.relay.configure({ version: 1, ticket: 'renewed' });
  expect(old.close).toHaveBeenCalledOnce();
  stale?.('session', Uint8Array.of(1)); expect(test.record).not.toHaveBeenCalled();
  const next = test.sockets[1]; next.ready();
  staleClose?.({ code: 4001 }); expect(test.relay.available()).toBe(true);
  next.onclose?.({ code: 1006 });
  await vi.advanceTimersByTimeAsync(1000);
  expect(test.sockets).toHaveLength(3); expect(test.fallback.send).not.toHaveBeenCalled();
  test.relay.close(); await vi.advanceTimersByTimeAsync(30_000);
  expect(test.sockets).toHaveLength(3);
});
it('keeps direct chat alive and suspends both file sockets until the session issues fresh tickets', async () => {
  const pc = fixture(), phone = fixture();
  const pair = hotLinkHarness({ bulkRelay: { pc: pc.relay, phone: phone.relay } });
  try {
    pc.sockets[0].ready(); phone.sockets[0].ready();
    await vi.advanceTimersByTimeAsync(4000);
    const invalidated = vi.fn();
    for (const [side, test] of [['pc', pc], ['phone', phone]] as const) {
      const bulk = pair.links[side].bulk;
      bulk.share();
      bulk.attach({ readyState: 'open', bufferedAmount: 0, send() {}, close() {},
        onLow: () => () => {}, onClose() {}, onMessage() {} });
      bulk.onInvalidated(invalidated);
      test.changed.mockImplementation(() => bulk.relayChanged());
    }
    const stale = pc.sockets[0].onbulk;
    // The file socket can close either before or after the main socket's offline event.
    phone.sockets[0].onclose?.({ code: 1006 });
    for (const link of Object.values(pair.links)) link.setRelayAvailable(false);
    stale?.('session', Uint8Array.of(1));
    expect(pc.record).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    for (const test of [pc, phone]) {
      expect(test.sockets).toHaveLength(1);
      expect(test.sockets[0].close).toHaveBeenCalledOnce();
      expect(test.relay.independent).toBe(true);
      expect(test.relay.available()).toBe(false);
      await expect(test.relay.send(Uint8Array.of(1))).rejects.toMatchObject({ code: 'PATH_UNAVAILABLE' });
      expect(test.fallback.send).not.toHaveBeenCalled();
      test.relay.configure({ version: 1, ticket: 'fresh' });
      test.relay.configure({ version: 1, ticket: 'fresh' });
      expect(test.sockets).toHaveLength(2);
      test.sockets[1].onopen?.(); test.sockets[1].ready();
      expect(JSON.parse(test.sockets[1].send.mock.calls[0][0]).ticket).toBe('fresh');
      expect(test.relay.available()).toBe(true);
    }
    pair.restoreRelay();
    await vi.advanceTimersByTimeAsync(1500);
    expect(pair.modes).toEqual({ phone: ['direct'], pc: ['direct'] });
    expect(invalidated).not.toHaveBeenCalled();
    for (const link of Object.values(pair.links)) expect(link.bulk.path).toBe('direct');
    expect(pair.error).not.toHaveBeenCalled();
  } finally { pair.close(); }
});
it('waits for another grant when the coordinator rejects file authentication', async () => {
  const test = fixture();
  test.sockets[0].onclose?.({ code: 4001 });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(test.sockets).toHaveLength(1);
  expect(test.relay.available()).toBe(false);
  test.relay.configure({ version: 1, ticket: 'capability' });
  expect(test.sockets).toHaveLength(2);
});
it('isolates a malformed file session and preserves compatibility when no capability was issued', async () => {
  const test = fixture(); test.sockets[0].ready();
  test.sockets[0].onbulk?.('wrong-session', Uint8Array.of(1));
  expect(test.relay.available()).toBe(false); expect(test.record).not.toHaveBeenCalled();
  const fallback = { available: () => true, send: vi.fn(async () => {}) };
  const legacy = new FileRelay({ url: () => '', sessionId: 'legacy', fallback,
    record: vi.fn(), changed: vi.fn(), quota: vi.fn() }); relays.push(legacy);
  legacy.suspend();
  await legacy.send(Uint8Array.of(1)); expect(fallback.send).toHaveBeenCalledOnce();
});
it('waits for a dedicated file path and supports cancellation instead of choosing chat RPC', async () => {
  const test = fixture(); const transport = new BulkTransport(test.relay); transport.setMode('relay');
  const signal = new AbortController(); const prepared = transport.prepare(signal.signal);
  const rejection = expect(prepared).rejects.toMatchObject({ code: 'CANCELLED' });
  signal.abort(); await vi.advanceTimersByTimeAsync(25); await rejection;
  test.sockets[0].ready(); await transport.prepare(); transport.close();
  expect(transport.path).toBeUndefined();
});
