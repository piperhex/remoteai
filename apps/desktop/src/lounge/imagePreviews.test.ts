import { afterEach, expect, it, vi } from 'vitest';
import { ImagePreviews } from '../../../../shared/lounge/imagePreviews';
import { boundedJpeg, THUMBNAIL_LIMIT } from '../../../../shared/lounge/imagePreviewCipher';
import type { SealImageBoxes } from '../../../../shared/lounge/imagePreviewCipher';
import type { LoungeAttachment } from '../../../../shared/lounge/attachments';
import type { LoungeMessage } from '../../../../shared/lounge/types';

const jpeg = new Uint8Array([255, 216, 255, 192, 0, 11, 8, 0, 72, 0, 144, 1, 1, 17, 0, 255, 217]);
const file: LoungeAttachment = { id: crypto.randomUUID(), device: crypto.randomUUID(), name: 'photo.png',
  mime: 'image/png', size: 12345, kind: 'image', grant: 'grant' };
const message: LoungeMessage = { type: 'message', sender: { id: 'alice', account: 'a' },
  recipient: { id: 'bob', account: 'b' }, id: crypto.randomUUID(), text: '', images: [], attachments: [file],
  sentAt: new Date().toISOString() };
const active: ImagePreviews[] = [];

function endpoint(user: string, cache: boolean, send = (_frame: Record<string, unknown>) => false,
  sealImageBoxes?: SealImageBoxes) {
  const previews = new ImagePreviews({ randomId: () => crypto.randomUUID(), send, session: {
    baseUrl: 'https://lounge.test', authorize: async () => ({ ticket: '' }),
    sync: { randomBytes: n => crypto.getRandomValues(new Uint8Array(n)), createPeer: vi.fn(),
      thumbnail: async () => jpeg, sealImageBoxes },
  } });
  previews.ready(user, { attachments: true, imagePreviewV1: true, imageCacheV1: cache });
  active.push(previews);
  return previews;
}
afterEach(() => { for (const previews of active.splice(0)) previews.stop(); vi.useRealTimers(); });

async function roundTrip(cache = false) {
  const target = endpoint('bob', cache);
  const key = target.publicKey()!;
  const sender: ImagePreviews = endpoint('alice', cache, frame => {
    queueMicrotask(() => sender.receive({ ...frame, keys: [key, key, 'bad'] }));
    return true;
  });
  const senderKey = sender.publicKey()!;
  const sealed = await sender.prepare(message.id, 'bob', [file], ['local']);
  expect(Object.keys(sealed!.boxes)).toEqual([key]);
  const packet = { senderKey, nonce: sealed!.nonce, box: sealed!.boxes[key], thumbnails: sealed!.thumbnails };
  return { target, sender, packet };
}

it('only a matching recipient and message may display the thumbnail, independently of temporary storage', async () => {
  const { target, sender, packet } = await roundTrip();
  const other = endpoint('bob', false);
  other.publicKey();
  other.accept(message, packet);
  expect(other.thumbnail(file, message)).toBeUndefined();
  expect(JSON.stringify(packet)).not.toContain(Buffer.from(jpeg).toString('base64'));
  target.accept(message, packet);
  expect(target.thumbnail(file, message)).toEqual({ width: 144, height: 72,
    uri: 'data:image/jpeg;base64,' + Buffer.from(jpeg).toString('base64') });
  expect(target.thumbnail(file, { ...message, id: 'another' })).toBeUndefined();
  expect(target.thumbnail({ ...file, device: 'another' }, message)).toBeUndefined();
  expect(target.copy(file, message)).toBeUndefined();
  expect(sender.claimUpload(file, message)).toBeUndefined();
  expect(message).not.toHaveProperty('imagePreview');
});

it('drops malformed and mismatched previews without altering the signed attachment', async () => {
  const { target, packet } = await roundTrip(true);
  for (const changed of [{ ...message, id: 'other' }, { ...message, recipient: undefined },
    { ...message, attachments: [{ ...file, size: 444 }] }, { ...message, sender: { id: 'eve', account: 'e' } }]) {
    target.accept(changed, packet);
    expect(target.copy(file, changed)).toBeUndefined();
  }
  const flipped = (text: string) => (text.startsWith('A') ? 'B' : 'A') + text.slice(1);
  for (const change of [{ box: flipped(packet.box) }, { nonce: 'x' },
    { thumbnails: { [file.id]: flipped(packet.thumbnails[file.id]) } }]) {
    target.accept(message, { ...packet, ...change });
    expect(target.thumbnail(file, message)).toBeUndefined();
    expect(target.copy(file, message)).toBeUndefined();
  }
  expect(file.grant).toBe('grant');
  expect(boundedJpeg(new Uint8Array(THUMBNAIL_LIMIT + 1))).toBe(false);
  const oversized = jpeg.slice(); oversized[10] = 181;
  expect(boundedJpeg(oversized)).toBe(false);
});

it('delivers different group previews on a warm socket and after key rotation', async () => {
  const reader = endpoint('bob', false);
  const key = reader.publicKey(true)!;
  const author: ImagePreviews = endpoint('alice', false, frame => {
    queueMicrotask(() => author.receive({ ...frame, keys: [key] }));
    return true;
  });
  const send = async () => {
    const outgoing = { ...message, id: crypto.randomUUID(), recipient: undefined };
    const senderKey = author.publicKey(true)!;
    const sealed = await author.prepare(outgoing.id, undefined, [file], ['local']);
    const packet = { senderKey, nonce: sealed!.nonce, box: sealed!.boxes[key], thumbnails: sealed!.thumbnails };
    reader.accept(outgoing, packet);
    expect(reader.thumbnail(file, outgoing)?.width).toBe(144);
    return packet;
  };
  const first = await send();
  const second = await send();
  expect(second.senderKey).toBe(first.senderKey);
  expect(second.nonce).not.toBe(first.nonce);
  expect(second.box).not.toBe(first.box);
  expect(second.thumbnails).not.toEqual(first.thumbnails);
  author.disconnect();
  author.ready('alice', { attachments: true, imagePreviewV1: true });
  expect((await send()).senderKey).not.toBe(first.senderKey);
});

function groupSender(sealImageBoxes: SealImageBoxes) {
  const readers = [endpoint('bob', false), endpoint('carol', false)];
  const keys = readers.map(reader => reader.publicKey(true)!);
  const sender: ImagePreviews = endpoint('alice', true, frame => {
    queueMicrotask(() => sender.receive({ ...frame, keys: [...keys, keys[0], 'invalid'] }));
    return true;
  }, sealImageBoxes);
  const publicKey = sender.publicKey(true)!;
  return { readers, sender, keys, publicKey, send: () => sender.prepare(message.id, undefined, [file], ['test']) };
}

it('uses only requested native envelopes and recomputes missing or malformed entries', async () => {
  const valid = 'A'.repeat(64);
  const adapter = vi.fn<SealImageBoxes>(async ({ targets }) => ({
    [targets[0]]: valid, [targets[1]]: 'bad', ['f'.repeat(64)]: valid,
  }));
  const group = groupSender(adapter);
  const packet = (await group.send())!;
  expect(adapter.mock.calls[0][0].targets).toEqual(group.keys);
  expect(Object.keys(packet.boxes)).toEqual(group.keys);
  expect(packet.boxes[group.keys[0]]).toBe(valid);
  const outgoing = { ...message, recipient: undefined };
  group.readers[1].accept(outgoing, { senderKey: group.publicKey, nonce: packet.nonce,
    box: packet.boxes[group.keys[1]], thumbnails: packet.thumbnails });
  expect(group.readers[1].thumbnail(file, outgoing)?.width).toBe(144);
  adapter.mockRejectedValueOnce(new Error('older module'));
  const fallback = (await group.send())!;
  expect(Object.keys(fallback.boxes)).toEqual(group.keys);
  expect(fallback.boxes[group.keys[0]]).not.toBe(valid);
});

it('includes a slow native worker in the send deadline and drops late results after disconnect', async () => {
  vi.useFakeTimers();
  let finish!: (value: unknown) => void;
  const worker = vi.fn<SealImageBoxes>(() => new Promise(resolve => { finish = resolve; }));
  const group = groupSender(worker);
  const pending = group.send();
  await vi.advanceTimersByTimeAsync(750);
  expect(worker).toHaveBeenCalledTimes(1);
  await expect(pending).resolves.toBeUndefined();
  expect(worker.mock.calls[0][0].root.every(byte => byte === 0)).toBe(true);
  finish({});
  const interrupted = group.send();
  await vi.advanceTimersByTimeAsync(1);
  group.sender.disconnect();
  finish({});
  await expect(interrupted).resolves.toBeUndefined();
  expect(group.sender.claimUpload(file, message)).toBeUndefined();
});

it('hands off one upload, rotates socket keys and wipes retained copy keys on account change', async () => {
  const { target, sender, packet } = await roundTrip(true);
  target.accept(message, packet);
  const material = target.copy(file, message)!;
  const upload = sender.claimUpload(file, message)!;
  expect(upload).toEqual(material);
  expect(sender.claimUpload(file, message)).toBeUndefined();
  expect(target.copy({ ...file, size: 3 << 20 }, message)).toBeUndefined();
  const before = target.publicKey();
  expect(target.publicKey(true)).not.toBe(before);
  target.disconnect();
  expect(target.publicKey()).not.toBe(before);
  target.ready('bob', { attachments: true, imagePreviewV1: true, imageCacheV1: true });
  expect(target.copy(file, message)).toBe(material);
  target.ready('new-account', { attachments: true, imagePreviewV1: true, imageCacheV1: true });
  expect(target.thumbnail(file, message)).toBeUndefined();
  expect(material.key.every(byte => byte === 0)).toBe(true);
  expect(upload.key.some(byte => byte !== 0)).toBe(true);
});

it('expires keys and thumbnails and never delays an unsupported or disconnected send indefinitely', async () => {
  const { target, packet } = await roundTrip(true);
  vi.useFakeTimers();
  target.accept(message, packet);
  const copy = target.copy(file, message)!;
  await vi.advanceTimersByTimeAsync(600_001);
  expect(target.thumbnail(file, message)).toBeUndefined();
  expect(target.copy(file, message)).toBeUndefined();
  expect(copy.key.every(byte => byte === 0)).toBe(true);
  const unavailable = endpoint('alice', false, () => true);
  unavailable.publicKey();
  const pending = unavailable.prepare('new', 'bob', [file], ['input']);
  await vi.advanceTimersByTimeAsync(750);
  await expect(pending).resolves.toBeUndefined();
  const interrupted = unavailable.prepare('new', 'bob', [file], ['input']);
  unavailable.disconnect();
  await expect(interrupted).resolves.toBeUndefined();
});
