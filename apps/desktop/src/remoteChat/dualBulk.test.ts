import { expect, it, vi } from 'vitest';
import { BulkTransport, type BinaryChannel } from '../../../../shared/remote-chat/bulkTransport';
import { BULK_LIMITS } from '../../../../shared/remote-chat/bulkLimits';
import { BulkCipher } from '../../../../shared/remote-chat/bulkCipher';
import { OrderedFileRecords } from '../../../../shared/remote-chat/orderedFileRecords';

function binary(size = 16_384) {
  let state = 'open', closed = () => {};
  const target = { peer: crypto.randomUUID(), channel: 'file' };
  const socket = { get readyState() { return state; }, nativeRtcHandle: target, bufferedAmount: 0,
    maxRecordBytes: size, send: vi.fn(), close: () => { state = 'closed'; closed(); },
    onMessage() {}, onLow: () => () => {}, onClose: callback => { closed = callback; } } satisfies BinaryChannel;
  return socket;
}

function pair() {
  const context = { transferId: crypto.randomUUID(), epoch: crypto.randomUUID(), manifestId: 'e'.repeat(64),
    desktopKey: 'pc', clientKey: 'phone', sessionId: 'session' };
  const root = new Uint8Array(32).fill(8);
  const sender = new BulkCipher(root, { ...context, desktop: true });
  const receiver = new BulkCipher(root, { ...context, desktop: false });
  const requestId = crypto.randomUUID();
  const records = Array.from({ length: 32 }, (_, offset) =>
    sender.encrypt({ requestId, block: 0, offset }, Uint8Array.of(offset)));
  const transport = new BulkTransport();
  const a = binary(), b = binary();
  transport.share();
  transport.attach(a);
  transport.setMode('direct');
  transport.setDirectPaths('rtc');
  const invalidated = vi.fn();
  transport.onInvalidated(invalidated);
  const received: number[] = [];
  const failed = vi.fn();
  transport.listen(context.transferId, { epoch: context.epoch, path: 'direct',
    record: record => received.push(receiver.decrypt(record).bytes[0]), failed });
  transport.attach(b, 'rtc', true);
  return { a, b, transport, records, received, failed, invalidated, context };
}

it('adds a validated lane without restarting a file and decrypts swapped batches in sequence', () => {
  const { transport, records, received, failed, invalidated } = pair();
  transport.setDirectPaths('rtc', 'rtc');
  expect(transport.parallelFiles).toBe(true);
  for (const record of records.slice(16)) transport.receive(record, 'direct');
  expect(received).toEqual([]);
  for (const record of records.slice(0, 16)) transport.receive(record, 'direct');
  expect(received).toEqual(records.map((_, i) => i));
  expect(failed).not.toHaveBeenCalled();
  expect(invalidated).not.toHaveBeenCalled();
  transport.receive(records[0], 'direct');
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ code: 'REPLAY' }));
  transport.close();
});

it('keeps the first path active through loss of the other binary channel and fences late packets once', () => {
  const { transport, a, b, failed, context, records, invalidated } = pair();
  transport.setDirectPaths('rtc', 'rtc');
  transport.receive(records[1], 'direct');
  b.close();
  expect(transport.path).toBe('direct');
  expect(transport.currentFileTarget(b)).toBeUndefined();
  expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'PATH_UNAVAILABLE' }));
  const resumed = vi.fn();
  transport.listen(context.transferId, { path: 'direct', epoch: crypto.randomUUID(), record: resumed, failed });
  transport.setDirectPaths('rtc');
  transport.receive(records[0], 'direct');
  expect(resumed).not.toHaveBeenCalled();
  expect(invalidated).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledOnce();
  expect(transport.nextFileChannel(16_384)).toBe(a);
  transport.close();
});

it('excludes unverified, congested and undersized binary sockets', async () => {
  const { transport, a, b, records } = pair();
  const send = () => transport.sendBatch(records.slice(0, 16), 'direct', new AbortController().signal);
  await send();
  expect(a.send).toHaveBeenCalledTimes(16);
  expect(b.send).not.toHaveBeenCalled();
  transport.setDirectPaths('rtc', 'rtc');
  a.bufferedAmount = BULK_LIMITS.transportHighBytes;
  await send();
  expect(b.send).toHaveBeenCalledTimes(16);
  a.bufferedAmount = 0;
  b.maxRecordBytes = 1024;
  expect(transport.nextFileChannel(16_384)).toBe(a);
  a.maxRecordBytes = 1024;
  expect(() => transport.nextFileChannel(16_384)).toThrow();
  transport.close();
});

it('keeps small file batches off a socket with a pending IPC call', async () => {
  const { transport, a, b } = pair();
  transport.setDirectPaths('rtc', 'rtc');
  await transport.withFileChannel(1024, async lane => {
    expect(lane).toBe(a);
    expect(transport.nextFileChannel(1024)).toBe(b);
    expect(transport.nextFileChannel(1024)).toBe(b);
  });
  expect(transport.nextFileChannel(1024)).toBe(a);
  transport.close();
});

it('serializes streams and file writes per socket without blocking the other socket', async () => {
  const { transport, a, b, records } = pair();
  transport.setDirectPaths('rtc', 'rtc');
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const sendBatch = vi.fn().mockReturnValueOnce(blocked).mockResolvedValue(undefined);
  Object.assign(a, { sendBatch });
  const stream = { transferId: crypto.randomUUID(), epoch: crypto.randomUUID() };
  const key = new Uint8Array(32).fill(1);
  const cipher = new BulkCipher({ sendKey: key, receiveKey: key }, stream);
  const packet = cipher.encrypt({ requestId: crypto.randomUUID(), block: 0, offset: 0 }, Uint8Array.of(1));
  transport.listenStream(stream.transferId, {
    epoch: stream.epoch, record: vi.fn(), changed: vi.fn(), closed: vi.fn(),
  });
  cipher.destroy();
  const signal = new AbortController().signal;
  const first = transport.sendBatch([records[0]], 'direct', signal, a);
  const next = transport.send(packet, 'direct', signal);
  await transport.sendBatch([records[2]], 'direct', signal, b);
  expect(sendBatch).toHaveBeenCalledOnce();
  expect(b.send).toHaveBeenCalledOnce();
  release();
  await Promise.all([first, next]);
  expect(sendBatch).toHaveBeenCalledTimes(2);
  transport.close();
});

it('bounds reordered data by both sequence gap and total buffered bytes and rejects queued duplicates', () => {
  const delivered = vi.fn();
  const queue = new OrderedFileRecords(delivered);
  const full = new Uint8Array(BULK_LIMITS.recordBytes);
  expect(() => queue.accept(514, full)).toThrow();
  queue.accept(2, full);
  expect(() => queue.accept(2, full)).toThrow();
  const maximum = (BULK_LIMITS.peerRequestBytes + BULK_LIMITS.transportHighBytes) / full.length;
  for (let index = 3; index <= maximum + 1; index++) queue.accept(index, full);
  expect(() => queue.accept(maximum + 2, full)).toThrow();
  expect(delivered).not.toHaveBeenCalled();
  queue.accept(1, full);
  expect(delivered).toHaveBeenCalledTimes(maximum + 1);
});
