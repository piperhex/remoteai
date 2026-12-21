import { afterEach, expect, it, vi } from 'vitest';
import { ImageCopies } from '../../../../shared/lounge/imageCopies';
import { copyKey } from '../../../../shared/lounge/imagePreviewCipher';
import { sendImageRecords } from '../../../../shared/lounge/imageRelay';
import { AttachmentInterrupted, type LoungeAttachment } from '../../../../shared/lounge/attachments';
import type { ChatSocket } from '../../../../shared/remote-chat/client/socket';
import { DEFAULT_CHAT_POLICY, setChatPolicy } from '../../../../shared/remote-chat/policy';

afterEach(() => { setChatPolicy(DEFAULT_CHAT_POLICY); vi.useRealTimers(); });

it('restores from encrypted records after the author disconnects and discards a mismatched key', async () => {
  const data = Uint8Array.from({ length: 350_003 }, (_, i) => i % 211);
  const file: LoungeAttachment = { id: crypto.randomUUID(), device: crypto.randomUUID(), name: 'image.png',
    grant: 'verified', kind: 'image', size: data.length, mime: 'image/png' };
  const copy = copyKey(crypto.getRandomValues(new Uint8Array(32)), file.id);
  const records: Uint8Array[] = [];
  const author: ImageCopies = new ImageCopies({
    send: (text: string) => {
      const frame = JSON.parse(text);
      expect(frame).toEqual({ type: 'image-copy-put', grant: 'verified', copyId: copy.id, id: copy.id });
      author.control({ type: 'image-copy-ready', id: frame.id, accepted: true });
    },
    sendBulk: async (session: string, batch: Uint8Array[]) => {
      expect(session).toBe('image-copy-' + copy.id);
      records.push(...batch);
    },
  } as unknown as ChatSocket, crypto.randomUUID.bind(crypto));
  await author.upload(file, copy, async () => ({ ...file, read: vi.fn(),
    readBytes: async (start, length) => data.subarray(start, start + length) }));
  author.close();
  expect(records.length).toBeGreaterThan(16);
  expect(Buffer.concat(records).includes(Buffer.from(data.subarray(0, 256)))).toBe(false);
  const cancelled = vi.fn();
  const reader: ImageCopies = new ImageCopies({
    send: (text: string) => {
      const frame = JSON.parse(text);
      if (frame.type === 'image-copy-cancel') { cancelled(); return; }
      expect(frame).toMatchObject({ type: 'image-copy-get', grant: 'verified', copyId: copy.id });
      for (const record of records) reader.receive('image-copy-' + frame.id, record);
    },
  } as unknown as ChatSocket, crypto.randomUUID.bind(crypto));
  const values: Buffer[] = [];
  const sink = { write: async (base64: string) => { values.push(Buffer.from(base64, 'base64')); },
    finish: vi.fn(async () => 'stored'), abort: vi.fn(async () => {}) };
  await expect(reader.download(file, { id: copy.id, key: new Uint8Array(32) }, sink, {}))
    .rejects.toBeInstanceOf(AttachmentInterrupted);
  expect(sink.abort).toHaveBeenCalledOnce();
  expect(sink.finish).not.toHaveBeenCalled();
  await expect(reader.download(file, copy, sink, {})).resolves.toBe('stored');
  expect(Buffer.concat(values).equals(Buffer.from(data))).toBe(true);
  expect(cancelled).toHaveBeenCalledTimes(2);
  reader.close();
});

it('paces concurrent uploads on the same relay and stops sending cancelled records', async () => {
  vi.useFakeTimers();
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, relayMaxFramesPerSecond: 10 });
  const sent: string[] = [];
  const socket = { readyState: 1, sendBulk: async (id: string) => { sent.push(id); } } as unknown as ChatSocket;
  const records = Array.from({ length: 3 }, () => new Uint8Array(500));
  const abort = new AbortController();
  const first = sendImageRecords(socket, 'first', records, abort.signal);
  const second = sendImageRecords(socket, 'second', records);
  const cancelled = expect(first).rejects.toBeInstanceOf(AttachmentInterrupted);
  await vi.advanceTimersByTimeAsync(120);
  expect(sent).toEqual(['first']);
  abort.abort();
  await vi.advanceTimersByTimeAsync(500);
  await cancelled;
  await second;
  expect(sent).toEqual(['first', 'second', 'second', 'second']);
});

it('keeps unlimited relays batched and respects configured byte limits', async () => {
  vi.useFakeTimers();
  const sendBulk = vi.fn(async () => {});
  const socket = { readyState: 1, sendBulk } as unknown as ChatSocket;
  const batch = Array.from({ length: 16 }, () => new Uint8Array(16_384));
  await sendImageRecords(socket, 's', batch);
  expect(sendBulk).toHaveBeenCalledOnce();
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, relayMaxMbPerSecond: 1 });
  const start = Date.now();
  const timed = sendImageRecords(socket, 's', batch).then(() => Date.now() - start);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await timed).toBeGreaterThan(230);
  expect(sendBulk.mock.calls.length).toBeGreaterThan(3);
});
