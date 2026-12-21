import { expect, it, vi } from 'vitest';
import { BulkTransport, type BinaryChannel } from '../../../../shared/remote-chat/bulkTransport';
import { BulkCipher } from '../../../../shared/remote-chat/bulkCipher';
import { BULK_LIMITS } from '../../../../shared/remote-chat/bulkLimits';
import { BULK_PAYLOAD_BYTES } from '../../../../shared/remote-chat/bulkProtocol';

function channel() {
  let closed = () => {};
  const value: BinaryChannel = { readyState: 'open', bufferedAmount: 0, send: vi.fn(),
    close: vi.fn(() => closed()), onMessage() {}, onLow: () => () => {}, onClose: callback => { closed = callback; } };
  return value;
}

function fixture() {
  const context = { transferId: crypto.randomUUID(), epoch: crypto.randomUUID(), manifestId: 'f'.repeat(64),
    desktopKey: 'host', clientKey: 'viewer', sessionId: 'session', desktop: true };
  const cipher = new BulkCipher(new Uint8Array(32).fill(8), context);
  const record = cipher.encrypt({ requestId: crypto.randomUUID(), block: 0, offset: 0 }, Uint8Array.of(7));
  const relay = { available: () => true, send: vi.fn(async () => {}) };
  const transport = new BulkTransport(relay);
  transport.setMode('relay');
  const receive = vi.fn(), failed = vi.fn(), invalidated = vi.fn();
  const unlisten = transport.listen(context.transferId, {
    epoch: context.epoch, path: 'relay', record: receive, failed,
  });
  transport.onInvalidated(invalidated);
  return { transport, record, relay, receive, failed, invalidated, unlisten, cipher, context };
}

it('keeps a replacement receiver when the old download unsubscribes after a shared path switch', () => {
  const { transport, record, unlisten, context, failed } = fixture();
  transport.share();
  transport.attach(channel());
  transport.setMode('direct');
  expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'PATH_UNAVAILABLE' }));
  const epoch = crypto.randomUUID();
  const resumed = new BulkCipher(new Uint8Array(32).fill(8), { ...context, epoch });
  const next = resumed.encrypt({ requestId: crypto.randomUUID(), block: 1, offset: 0 }, Uint8Array.of(8));
  const received = vi.fn();
  transport.listen(context.transferId, { epoch, path: 'direct', record: received, failed: vi.fn() });
  unlisten();
  transport.receive(record, 'relay');
  transport.receive(next, 'direct');
  expect(received).toHaveBeenCalledExactlyOnceWith(next);
  transport.close();
});

it('bounds shared RTC writes and wakes a blocked file sender on fallback', async () => {
  const { transport, record } = fixture();
  const rtc = { ...channel(), bufferedAmount: BULK_LIMITS.transportHighBytes };
  const remove = vi.fn();
  rtc.onLow = vi.fn(() => remove);
  transport.share();
  transport.attach(rtc);
  transport.setMode('direct');
  const pending = transport.send(record, 'direct', new AbortController().signal);
  await Promise.resolve();
  expect(rtc.onLow).toHaveBeenCalledOnce();
  expect(rtc.send).not.toHaveBeenCalled();
  transport.setMode('relay');
  await expect(pending).rejects.toMatchObject({ code: 'PATH_UNAVAILABLE' });
  expect(remove).toHaveBeenCalledOnce();
  transport.close();
});

it('fills one shared RTC batch and lets a low-water callback replace an extra yield', async () => {
  const { transport, cipher } = fixture();
  const payload = new Uint8Array(BULK_PAYLOAD_BYTES);
  const requestId = crypto.randomUUID();
  const batch = Array.from({ length: BULK_LIMITS.sendBatchRecords }, (_, i) =>
    cipher.encrypt({ requestId, block: 0, offset: i * payload.length }, payload));
  let buffered = 0;
  const yieldTask = vi.fn(async () => {});
  const low = vi.fn((wake: () => void) => {
    queueMicrotask(() => { buffered = BULK_LIMITS.transportLowBytes; wake(); });
    return () => {};
  });
  const rtc = { ...channel(), get bufferedAmount() { return buffered; }, onLow: low,
    send: (bytes: Uint8Array) => { buffered += bytes.length; } };
  transport.share(); transport.attach(rtc); transport.setMode('direct');
  vi.stubGlobal('scheduler', { yield: yieldTask });
  try {
    const signal = new AbortController().signal;
    await transport.sendBatch(batch, 'direct', signal);
    expect(buffered).toBe(BULK_LIMITS.transportHighBytes);
    expect(low).not.toHaveBeenCalled();
    await transport.send(batch[0], 'direct', signal);
    expect(low).toHaveBeenCalledOnce();
    expect(yieldTask).not.toHaveBeenCalled();
    expect(buffered).toBe(BULK_LIMITS.transportLowBytes + batch[0].length);
  } finally { vi.unstubAllGlobals(); transport.close(); }
});

it('yields during shared RTC bursts and fences queued bytes even when direct immediately recovers', async () => {
  const { transport, cipher } = fixture();
  const rtc = channel();
  transport.share(); transport.attach(rtc); transport.setMode('direct');
  const signal = new AbortController().signal;
  const requestId = crypto.randomUUID();
  const payload = new Uint8Array(16_000);
  const next = (index: number) => cipher.encrypt({ requestId, block: 0, offset: index * payload.length }, payload);
  const batch = Array.from({ length: BULK_LIMITS.sendBatchRecords }, (_, i) => next(i));
  await transport.sendBatch(batch, 'direct', signal);
  const changeRoute = vi.fn(async () => {
    transport.setMode('relay');
    transport.setMode('direct');
  });
  vi.stubGlobal('scheduler', { yield: changeRoute });
  try {
    await expect(transport.send(next(batch.length), 'direct', signal)).rejects.toMatchObject({
      code: 'PATH_UNAVAILABLE',
    });
    expect(changeRoute).toHaveBeenCalledOnce();
    expect(rtc.send).toHaveBeenCalledTimes(batch.length);
  } finally { vi.unstubAllGlobals(); transport.close(); }
});

it.each(['native', 'legacy'])('preserves the %s file queue budget outside shared RTC', async route => {
  const { transport, record } = fixture();
  const target = { ...channel(), bufferedAmount: 128 * 1024 };
  if (route === 'native') { transport.share(); transport.attach(target, 'native'); }
  else { transport.isolate(); transport.attach(target); }
  transport.setMode('direct');
  await transport.send(record, 'direct', new AbortController().signal);
  expect(target.send).toHaveBeenCalledWith(record);
  transport.close();
});

it('keeps independent direct file traffic through chat mode changes and relay failure', async () => {
  const test = fixture(); test.transport.isolate(); const file = channel(); test.transport.attach(file);
  test.invalidated.mockClear(); test.transport.setMode('connecting'); test.transport.relayChanged();
  test.transport.setMode('relay'); test.transport.setRelayBlocked(true);
  expect(test.transport.path).toBe('direct'); expect(test.invalidated).not.toHaveBeenCalled();
  await test.transport.send(test.record, 'direct', new AbortController().signal);
  expect(file.send).toHaveBeenCalledOnce();
  file.close(); expect(test.transport.path).toBeUndefined();
  test.transport.setRelayBlocked(false); expect(test.transport.path).toBe('relay');
  test.transport.close(); expect(test.transport.path).toBeUndefined();
});

it('uses an allowed relay for direct chat without a binary lane and prioritizes an available binary lane', async () => {
  const { transport, record, relay } = fixture();
  transport.setMode('direct');
  expect(transport.path).toBeUndefined();
  transport.share();
  expect(transport.path).toBe('relay');
  const signal = new AbortController().signal;
  await transport.send(record, 'relay', signal);
  transport.setRelayBlocked(true);
  expect(transport.path).toBeUndefined();
  await expect(transport.send(record, 'relay', signal)).rejects.toMatchObject({ code: 'PATH_UNAVAILABLE' });
  const native = channel();
  transport.attach(native, 'native');
  expect(transport.path).toBe('direct');
  await transport.send(record, 'direct', signal);
  expect(native.send).toHaveBeenCalledWith(record);
  expect(relay.send).toHaveBeenCalledOnce();
  native.close();
  expect(transport.path).toBeUndefined();
  transport.setRelayBlocked(false);
  expect(transport.path).toBe('relay');
  transport.close();
});

it('retains active binary relay transfers through a direct chat upgrade', () => {
  const { transport, record, failed, receive, invalidated } = fixture();
  transport.share();
  transport.setMode('direct');
  transport.receive(record, 'relay');
  transport.setMode('relay');
  expect(receive).toHaveBeenCalledWith(record);
  expect(failed).not.toHaveBeenCalled();
  expect(invalidated).not.toHaveBeenCalled();
  transport.close();
});

it('keeps a live relay transfer when background direct attempts attach, replace and close', async () => {
  const test = fixture(); const first = channel(), second = channel();
  test.transport.attach(first); test.transport.attach(second); second.close();
  test.transport.receive(test.record, 'relay');
  await test.transport.send(test.record, 'relay', new AbortController().signal);
  expect(test.invalidated).not.toHaveBeenCalled();
  expect(test.failed).not.toHaveBeenCalled();
  expect(test.receive).toHaveBeenCalledWith(test.record);
  expect(test.relay.send).toHaveBeenCalledWith(test.record);
});

it('fences selected direct channels exactly once and ignores closure of an obsolete channel', () => {
  const test = fixture(); const first = channel(), second = channel();
  test.transport.attach(first); test.transport.setMode('direct'); test.invalidated.mockClear();
  test.transport.attach(first);
  expect(first.close).not.toHaveBeenCalled();
  expect(test.invalidated).not.toHaveBeenCalled();
  test.transport.attach(second);
  expect(test.invalidated).toHaveBeenCalledTimes(1);
  first.close();
  expect(test.invalidated).toHaveBeenCalledTimes(1);
  second.close();
  expect(test.invalidated).toHaveBeenCalledTimes(2);
});

it('does not replay a queued batch after the path leaves and returns to relay', async () => {
  const test = fixture();
  let finish = () => {};
  test.relay.send.mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
  const signal = new AbortController().signal;
  const first = test.transport.send(test.record, 'relay', signal);
  await Promise.resolve();
  const queued = test.transport.sendBatch([test.record, test.record], 'relay', signal);
  const rejected = expect(queued).rejects.toMatchObject({ code: 'PATH_UNAVAILABLE' });
  test.transport.setMode('direct'); test.transport.setMode('relay'); finish();
  await first; await rejected;
  expect(test.relay.send).toHaveBeenCalledTimes(1);
});

it('validates the entire batch and its memory bound before forwarding any records', async () => {
  const test = fixture(); const signal = new AbortController().signal;
  await expect(test.transport.sendBatch([test.record, new Uint8Array(2)], 'relay', signal)).rejects.toThrow();
  await expect(test.transport.sendBatch(Array.from({ length: 17 }, () => test.record), 'relay', signal))
    .rejects.toMatchObject({ code: 'RESOURCE_LIMIT' });
  expect(test.relay.send).not.toHaveBeenCalled();
});

it('keeps a healthy native file channel across RTC replacement and switches only when it closes', async () => {
  const test = fixture(); const native = channel(), rtc = channel();
  test.transport.attach(native, 'native'); test.transport.setMode('direct'); test.invalidated.mockClear();
  test.transport.attach(rtc); test.transport.attach(channel()); rtc.close();
  expect(test.invalidated).not.toHaveBeenCalled(); expect(native.close).not.toHaveBeenCalled();
  await test.transport.send(test.record, 'direct', new AbortController().signal);
  expect(native.send).toHaveBeenCalledWith(test.record);
  native.close(); expect(test.invalidated).toHaveBeenCalledOnce();
  expect(test.transport.path).toBe('direct');
  test.transport.close();
});

it('uses the desktop RTC sender for new files without moving port streams or invalidating mesh', async () => {
  const { transport, record, invalidated } = fixture();
  const mesh = channel(), rtc = { ...channel(), nativeRtcHandle: { peer: 'pc', channel: 'file' } };
  transport.share(); transport.attach(mesh, 'native'); transport.setMode('direct');
  invalidated.mockClear();
  transport.attach(rtc);
  expect(transport.fileSender().target).toEqual(rtc.nativeRtcHandle);
  await transport.send(record, 'direct', new AbortController().signal);
  expect(mesh.send).toHaveBeenCalledWith(record);
  expect(rtc.send).not.toHaveBeenCalled();
  rtc.close();
  expect(transport.fileSender().target).toBeUndefined();
  expect(transport.path).toBe('direct');
  expect(invalidated).not.toHaveBeenCalled();
  transport.close();
});
