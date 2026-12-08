import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebDownloadManager } from '../../../../shared/downloads/manager';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { openInstallerTransfer } from '../../../../shared/browser/downloads/installerTransfer';
import '../../../../shared/browser/downloads/websiteDownloads';

vi.mock('antd-mobile', () => ({ Dialog: { confirm: vi.fn() } }));
const storage = vi.hoisted(() => ({
  listDownloads: vi.fn<() => Promise<DownloadTask[]>>(),
  resetDownload: vi.fn(async (_task: DownloadTask) => {}),
  storeDownload: vi.fn(async (_task: DownloadTask) => {}),
  storeChunk: vi.fn(async (_task: DownloadTask, _offset: number, _blob: Blob) => {}),
}));
vi.mock('../../../../shared/downloads/storage', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../shared/downloads/storage')>(), ...storage,
}));
const url = 'https://persistent.oaistatic.com/codex-app-prod/releases/26.1201.5006.0/ChatGPT-x64.msix';
const task: DownloadTask = { id: 'installer', name: 'ChatGPT-x64.msix', website: url, status: 'queued',
  size: 0, received: 0, message: '', createdAt: 1,
  source: { owner: 'local', deviceId: 'browser', deviceName: 'CDN', scope: 'computer', path: 'ChatGPT-x64.msix' } };
const fetchFile = vi.fn<typeof fetch>();
const tail = new Uint8Array([7, 8, 9]);
const partial = (headers: HeadersInit) => new Response(tail, { status: 206, headers });
const signal = () => new AbortController().signal;
beforeEach(() => {
  vi.clearAllMocks();
  storage.listDownloads.mockResolvedValue([]);
  vi.stubGlobal('fetch', fetchFile);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

it('retries a broken stream automatically from its last durable byte and keeps the full file', async () => {
  const head = new Uint8Array(1024 * 1024).fill(42);
  const size = head.length + tail.length;
  let sent = false;
  const broken = new ReadableStream<Uint8Array>({ pull(controller) {
    if (sent) controller.error(new TypeError('connection reset'));
    else { sent = true; controller.enqueue(head); }
  } }, { highWaterMark: 0 });
  fetchFile.mockResolvedValueOnce(new Response(broken, { headers: { 'content-length': String(size) } }))
    .mockResolvedValueOnce(partial({ 'content-length': String(tail.length) }));
  const manager = new WebDownloadManager();
  await manager.enqueueManaged(task);
  await vi.waitFor(() => expect(manager.snapshot()[0]?.status).toBe('ready'), { timeout: 5_000 });
  expect(fetchFile).toHaveBeenCalledTimes(2);
  expect(fetchFile.mock.calls[1][1]?.headers).toEqual({ Range: `bytes=${head.length}-` });
  expect(storage.resetDownload).toHaveBeenCalledOnce();
  expect(storage.storeChunk.mock.calls.map(([, offset]) => offset)).toEqual([0, head.length]);
  const bytes = new Blob(storage.storeChunk.mock.calls.map(([, , blob]) => blob));
  expect(await bytes.arrayBuffer()).toEqual(await new Blob([head, tail]).arrayBuffer());
  expect(manager.snapshot()[0]).toMatchObject({ received: size, size });
});

it('resumes a failed record written by the previous app after reopening Downloads', async () => {
  storage.listDownloads.mockResolvedValue([{ ...task, status: 'failed', received: 37, size: 40 }]);
  fetchFile.mockResolvedValueOnce(partial({ 'content-range': 'bytes 37-39/40' }));
  const manager = new WebDownloadManager();
  await manager.initialize();
  await manager.resume(task.id);
  await vi.waitFor(() => expect(manager.snapshot()[0]?.status).toBe('ready'));
  expect(storage.resetDownload).not.toHaveBeenCalled();
  expect(storage.storeChunk.mock.calls[0][1]).toBe(37);
});

it.each([
  partial({ 'content-length': '1' }),
  partial({ 'content-length': '3', 'content-range': 'bytes 12-14/40' }),
  new Response(null, { status: 416 }),
])('discards an inconsistent range and requests a complete copy', async response => {
  fetchFile.mockResolvedValueOnce(response).mockResolvedValueOnce(new Response(tail));
  const transfer = await openInstallerTransfer({ ...task, received: 37, size: 40 }, url, signal());
  expect(transfer.offset).toBe(0);
  expect(transfer.response.status).toBe(200);
  expect(fetchFile.mock.calls[1][1]?.headers).toBeUndefined();
});

it('writes from zero if the server ignores Range or an old URL can point to a new release', async () => {
  const oldUrl = url.replace('releases/26.1201.5006.0/', '');
  for (const address of [url, oldUrl]) {
    fetchFile.mockResolvedValueOnce(new Response(tail));
    const transfer = await openInstallerTransfer({ ...task, received: 37, size: 40 }, address, signal());
    expect(transfer.offset).toBe(0);
  }
  expect(fetchFile.mock.calls[0][1]?.headers).toEqual({ Range: 'bytes=37-' });
  expect(fetchFile.mock.calls[1][1]?.headers).toBeUndefined();
});

it('treats a stalled connection as retryable and leaves user cancellation under user control', async () => {
  vi.useFakeTimers();
  fetchFile.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
  }));
  const stalled = expect(openInstallerTransfer(task, url, signal())).rejects.toThrow('client.downloads.browser.failed');
  await vi.advanceTimersByTimeAsync(60_000);
  await stalled;
  const controller = new AbortController();
  const cancelled = expect(openInstallerTransfer(task, url, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  controller.abort();
  await cancelled;
});
