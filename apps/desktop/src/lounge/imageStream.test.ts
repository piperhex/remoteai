import { afterEach, expect, it, vi } from 'vitest';
import { BulkCipher } from '../../../../shared/remote-chat/bulkCipher';
import { BulkTransport } from '../../../../shared/remote-chat/bulkTransport';
import type { ChatLink } from '../../../../shared/remote-chat/link';
import type { RpcMessage } from '../../../../shared/remote-chat/protocol';
import { AttachmentInterrupted, type AttachmentSink,
  type LoungeAttachment } from '../../../../shared/lounge/attachments';
import { ImageStream, imageCredit } from '../../../../shared/lounge/imageStream';
import { IMAGE_WINDOW, ImageWriter } from '../../../../shared/lounge/imageRecords';

const active: ImageStream[] = [];
afterEach(() => { for (const stream of active.splice(0)) stream.close(); vi.useRealTimers(); });
const makeRange = (size: number) => ({ id: crypto.randomUUID(), fileId: crypto.randomUUID(), size });
function keys(id: string) {
  const key = new Uint8Array(32).fill(42);
  return new BulkCipher({ sendKey: key, receiveKey: key }, { transferId: id, epoch: id });
}

function memorySink() {
  const parts: Uint8Array[] = [];
  const sink: AttachmentSink = { write: vi.fn(), writeBytes: vi.fn(async bytes => { parts.push(bytes); }),
    finish: vi.fn(async () => 'local-file'), abort: vi.fn(async () => {}) };
  return { parts, sink };
}

function loopback(size: number, behavior: 'healthy' | 'gap' | 'corrupt' = 'healthy') {
  const range = makeRange(size);
  const file: LoungeAttachment = { id: range.fileId, kind: 'image', device: 'device', mime: 'image/png',
    name: 'image.png', size };
  const bytes = Uint8Array.from({ length: size }, (_, i) => i % 251);
  const source = { ...file, read: vi.fn(),
    readBytes: vi.fn(async (offset, length) => bytes.slice(offset, offset + length)) };
  const { sink, parts } = memorySink();
  const createBulkCipher = async () => keys(range.id);
  const credits: number[] = [];
  const relay = new BulkTransport({ available: () => true, send: vi.fn(), sendBatch: async batch => {
    // A direct upgrade can finish before the last relay batch. Exercise both orders, including repeats.
    const records = [...batch].reverse();
    if (behavior === 'corrupt') records[0][records[0].length - 1] ^= 1;
    if (behavior === 'gap') records.pop();
    for (const record of records) relay.receive(record, 'direct');
    if (records[0]) relay.receive(records[0], 'relay');
    await Promise.resolve();
  } });
  relay.share(); relay.setMode('relay');
  const makeLink = (send: (frame: RpcMessage) => void) =>
    ({ bulk: relay, createBulkCipher, send: async (frame: RpcMessage) => send(frame) }) as unknown as ChatLink;
  const sender: ImageStream = new ImageStream(range,
    makeLink(frame => receiver.receive(frame)), Promise.resolve(source));
  const receiver = new ImageStream(range, makeLink(frame => {
    credits.push(imageCredit(frame)!);
    sender.receive(frame);
  }));
  active.push(sender, receiver);
  return { file, sink, parts, bytes, source, credits, receiver, sender, relay };
}

it('streams through several windows without per-record requests and coalesces native writes', async () => {
  const { file, sink, parts, bytes, credits, receiver, source } = loopback(IMAGE_WINDOW * 2 + 333);
  const progress = vi.fn();
  await expect(receiver.download(file, sink, { progress })).resolves.toBe('local-file');
  expect(credits[0]).toBe(IMAGE_WINDOW);
  expect(credits.at(-1)).toBe(file.size);
  expect(credits.length).toBeLessThanOrEqual(4);
  expect(source.read).not.toHaveBeenCalled();
  expect(sink.write).not.toHaveBeenCalled();
  expect(parts.length).toBeLessThan(50);
  expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true);
  expect(progress).toHaveBeenLastCalledWith(1);
  expect(sink.abort).not.toHaveBeenCalled();
});

function openDirect(transport: BulkTransport) {
  transport.attach({
    readyState: 'open', bufferedAmount: 0,
    send: bytes => transport.receive(bytes, 'direct'),
    close() {}, onMessage() {}, onLow: () => () => {}, onClose() {},
  });
  transport.setMode('direct');
}

it('requests a typical image once on a direct connection and limits larger bursts', async () => {
  const small = loopback(1024 * 1024);
  openDirect(small.relay);
  await small.receiver.download(small.file, small.sink);
  expect(small.credits).toEqual([small.file.size]);
  const { relay, file, sink, parts, bytes, credits, receiver } = loopback(3 * 1024 * 1024 + 123);
  openDirect(relay);
  await receiver.download(file, sink);
  expect(credits[0]).toBe(1024 * 1024);
  expect(credits.at(-1)).toBe(file.size);
  expect(credits.length).toBeLessThanOrEqual(6);
  expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true);
});

it('bounds concurrent bursts before negotiation, then restores relay credit without a restart', async () => {
  const { relay, file, sink, receiver, credits, parts, bytes } = loopback(IMAGE_WINDOW + 123);
  const release = relay.listenImage(crypto.randomUUID(), {
    epoch: crypto.randomUUID(), changed() {}, closed() {}, record() {},
  });
  // The initial credit can be enqueued before either route is ready.
  relay.setMode('connecting');
  const queued = vi.spyOn(relay, 'sendBatch');
  const result = receiver.download(file, sink, { progress: () => relay.setMode('relay') });
  await vi.waitFor(() => expect(credits.length).toBe(1));
  const queuedBeforeReady = queued.mock.calls.length;
  openDirect(relay);
  await expect(result).resolves.toBe('local-file');
  expect(queuedBeforeReady).toBe(0);
  expect(credits).toEqual([256 * 1024, file.size]);
  expect(Buffer.concat(parts).equals(Buffer.from(bytes))).toBe(true);
  release();
});

it('never accepts a partial or modified image and releases the storage transaction', async () => {
  const { file, sink, receiver } = loopback(48_000, 'corrupt');
  await expect(receiver.download(file, sink)).rejects.toBeInstanceOf(AttachmentInterrupted);
  expect(sink.finish).not.toHaveBeenCalled();
  expect(sink.abort).toHaveBeenCalledOnce();
});

it('detects missing records after a route change before the ordinary stall timeout', async () => {
  vi.useFakeTimers();
  const { file, sink, receiver } = loopback(48_000, 'gap');
  const result = expect(receiver.download(file, sink)).rejects.toBeInstanceOf(AttachmentInterrupted);
  await vi.advanceTimersByTimeAsync(5100);
  await result;
  expect(sink.finish).not.toHaveBeenCalled();
  expect(sink.abort).toHaveBeenCalledOnce();
});

it('waits for the in-flight write before aborting and never publishes late progress', async () => {
  vi.useFakeTimers();
  const { file, sink, receiver } = loopback(180_000);
  let finish!: () => void;
  sink.writeBytes = vi.fn(() => new Promise<void>(done => { finish = done; }));
  const abort = new AbortController();
  const progress = vi.fn();
  const result = receiver.download(file, sink, { signal: abort.signal, progress });
  await vi.advanceTimersByTimeAsync(0);
  expect(sink.writeBytes).toHaveBeenCalledOnce();
  abort.abort();
  await vi.advanceTimersByTimeAsync(0);
  expect(sink.abort).not.toHaveBeenCalled();
  finish();
  await expect(result).rejects.toBeInstanceOf(AttachmentInterrupted);
  expect(sink.abort).toHaveBeenCalledOnce();
  expect(sink.finish).not.toHaveBeenCalled();
  expect(progress).not.toHaveBeenCalled();
});

it('rejects inconsistent authenticated offsets before touching storage', () => {
  const range = makeRange(16);
  const { sink } = memorySink();
  const writer = new ImageWriter({ range, sink, written: vi.fn(), failed: vi.fn() });
  const cipher = keys(range.id);
  const record = cipher.encrypt({ requestId: range.id, block: 0, offset: 4 }, new Uint8Array(8));
  expect(() => writer.record(cipher, record)).toThrow();
  expect(sink.writeBytes).not.toHaveBeenCalled();
  cipher.destroy();
});

it('does not start the sender from an invalid or over-budget credit', async () => {
  const { file, source, sender } = loopback(IMAGE_WINDOW + 1);
  for (const limit of [0, -1, 1.5, Number.NaN, IMAGE_WINDOW + 1, file.size + 1]) {
    sender.receive({ kind: 'request', method: 'request', id: sender.range.id,
      body: { protocol: 'lounge-image-stream-v1', limit } });
  }
  await Promise.resolve();
  expect(source.readBytes).not.toHaveBeenCalled();
});
