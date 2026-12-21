import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { LoungeAttachmentManager } from '../../../../shared/lounge/attachmentManager';
import { AttachmentInterrupted, type LoungeAttachment } from '../../../../shared/lounge/attachments';
import { ImageGrantRenewal, InvalidImageGrant } from '../../../../shared/lounge/imageGrantRenewal';
import type { LoungeMessage } from '../../../../shared/lounge/types';

const file: LoungeAttachment = { id: 'image', device: 'source', kind: 'image', grant: 'original',
  size: 128, mime: 'image/png', name: 'image.png' };
const message: LoungeMessage = { id: 'message', type: 'message', sender: { id: 'bob', account: 'bob' },
  images: [], text: '', attachments: [file], sentAt: new Date().toISOString() };
const uri = 'file:///saved.png';
function fixture() {
  const send = vi.fn((_frame: Record<string, unknown>) => true);
  const renewal = new ImageGrantRenewal({ self: () => 'alice', randomId: () => 'request', find: async () => message,
    send });
  const sink = { write: vi.fn(), finish: vi.fn(), abort: vi.fn() };
  const release = vi.fn();
  const store = { get: vi.fn(async (): Promise<string | undefined> => undefined),
    put: vi.fn(async () => {}), sink: vi.fn(async () => sink),
    subscribe: vi.fn((_id: string, _stored: (url: string) => void) => release) };
  const manager = new LoungeAttachmentManager({ randomId: () => crypto.randomUUID(), renewal,
    session: { baseUrl: 'https://lounge.test', attachmentImages: store, authorize: async () => ({ ticket: 'test' }) },
  });
  const download = vi.spyOn(manager, 'download').mockResolvedValue(uri);
  return { manager, store, sink, download, release, send, renewal };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('shares prefetch progress with late cards and keeps the background save when the last one unmounts', async () => {
  const { manager, download, store, release } = fixture();
  let finish!: () => void;
  download.mockImplementationOnce(async (_, __, options) => {
    options?.progress?.(0.5);
    await new Promise<void>(resolve => { finish = resolve; });
    options?.progress?.(1);
    return uri;
  });
  manager.prefetch([file], message);
  const original = manager.image(file);
  const first = vi.fn(), second = vi.fn();
  const left = manager.watchImage(file, message, first);
  await vi.advanceTimersByTimeAsync(0);
  const right = manager.watchImage(file, message, second);
  expect(first.mock.calls).toEqual([[0], [0.5]]);
  expect(second.mock.calls).toEqual([[0.5]]);
  expect(right.result).toBe(original);
  left.cancel();
  right.release?.();
  expect(download.mock.calls[0][2]?.signal?.aborted).toBe(false);
  finish();
  await expect(original).resolves.toBe(uri);
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenCalledTimes(1);
  expect(download).toHaveBeenCalledOnce();
  expect(store.put).toHaveBeenCalledWith(file.id, uri);
  expect(release).toHaveBeenCalledOnce();
});

it('resets progress, retries an interrupted read only once and allows another manual retry', async () => {
  const { manager, download, store } = fixture();
  const progress = vi.fn();
  download.mockImplementationOnce(async (_, __, options) => {
    options?.progress?.(0.5);
    throw new AttachmentInterrupted();
  }).mockRejectedValueOnce(new AttachmentInterrupted());
  const active = manager.watchImage(file, message, progress);
  const failure = expect(active.result).rejects.toBeInstanceOf(AttachmentInterrupted);
  await vi.advanceTimersByTimeAsync(999);
  expect(progress.mock.calls).toEqual([[0], [0.5], [0]]);
  expect(download).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(60_000);
  await failure;
  expect(download).toHaveBeenCalledTimes(2);
  expect(store.put).not.toHaveBeenCalled();
  await expect(manager.image(file)).resolves.toBe(uri);
});

it.each(['cancel', 'stop', 'saved'])('handles %s during the delay without sending a new request', async action => {
  const { manager, store, download, release } = fixture();
  download.mockRejectedValueOnce(new AttachmentInterrupted());
  const active = manager.watchImage(file, message, vi.fn());
  await vi.advanceTimersByTimeAsync(5);
  if (action === 'saved') {
    store.subscribe.mock.calls[0][1](uri);
    await expect(active.result).resolves.toBe(uri);
  } else {
    if (action === 'stop') manager.stop();
    else active.cancel();
    await expect(active.result).rejects.toThrow('client.lounge.fileUnavailable');
  }
  expect(vi.getTimerCount()).toBe(0);
  expect(release).toHaveBeenCalledOnce();
  expect(store.put).not.toHaveBeenCalled();
  expect(download).toHaveBeenCalledOnce();
});

it('does not start another download when the local store rejects the finished image', async () => {
  const { manager, store, sink, download } = fixture();
  store.put.mockRejectedValueOnce(new Error('quota'));
  await expect(manager.image(file)).rejects.toThrow('quota');
  expect(sink.abort).toHaveBeenCalledOnce();
  expect(download).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels grant renewal immediately and ignores a late grant', async () => {
  const { manager, download, send, renewal } = fixture();
  download.mockRejectedValueOnce(new InvalidImageGrant());
  const active = manager.watchImage(file, message, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(send).toHaveBeenCalledOnce();
  active.cancel();
  await expect(active.result).rejects.toThrow('client.lounge.fileUnavailable');
  renewal.receive({ ...send.mock.calls[0][0], type: 'image-grant', from: 'bob', grant: 'late' });
  expect(vi.getTimerCount()).toBe(0);
  expect(download).toHaveBeenCalledOnce();
});

it.each([
  { first: 'expired grant', failures: [new InvalidImageGrant(), new AttachmentInterrupted()],
    grants: ['original', 'renewed', 'renewed'] },
  { first: 'lost connection', failures: [new AttachmentInterrupted(), new InvalidImageGrant()],
    grants: ['original', 'original', 'renewed'] },
])('recovers from both failures ($first first) without reusing stale grants', async ({ failures, grants }) => {
  const { manager, download, send, renewal } = fixture();
  download.mockRejectedValueOnce(failures[0]).mockRejectedValueOnce(failures[1]);
  const result = expect(manager.image(file, message)).resolves.toBe(uri);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(send).toHaveBeenCalledOnce();
  renewal.receive({ ...send.mock.calls[0][0], type: 'image-grant', from: 'bob', grant: 'renewed' });
  await vi.advanceTimersByTimeAsync(1_000);
  await result;
  expect(download.mock.calls.map(([image]) => image.grant)).toEqual(grants);
  expect(send).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
