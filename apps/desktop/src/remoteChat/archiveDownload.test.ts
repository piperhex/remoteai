import { afterEach, expect, it, vi } from 'vitest';
import { openPreparedDownload, archivePercent, type ArchiveEvent, type ArchivePreparation, type ArchiveProgress }
  from '../../../../shared/remote-chat/archiveDownload';
import type { WatchGuiTool } from '../../../../shared/remote-chat/toolUpdates';
import { DownloadCancelled } from '../../../../shared/remote-chat/fileDownload';
import { projectDownloads } from '../../../../shared/project-browser/downloads';

const options = { transferId: 'task', scope: 'computer' as const, path: 'F:/dist' };
const progress: ArchiveProgress = { phase: 'compressing', processedBytes: 5, totalBytes: 10,
  completedFiles: 0, totalFiles: 1 };
const pending: ArchivePreparation = { preparationId: '11111111-1111-4111-8111-111111111111', progress, push: true };
const file = { id: '22222222-2222-4222-8222-222222222222', name: 'dist.zip', size: 10, mimeType: 'application/zip' };
afterEach(() => vi.useRealTimers());

function channel() {
  let send!: (event: ArchiveEvent) => void;
  let lost!: () => void;
  const stop = vi.fn();
  const watch: WatchGuiTool = (input, receive, unavailable) => {
    expect(input).toEqual({ operation: 'guiArchiveProgress', transferId: options.transferId,
      preparationId: pending.preparationId });
    send = receive as (event: ArchiveEvent) => void;
    lost = unavailable;
    return stop;
  };
  return { watch, stop, send: (finished: boolean) => send({ ...pending, finished }), offline: () => lost() };
}

it('keeps compression alive beyond the ordinary RPC timeout and returns the downloadable file', async () => {
  vi.useFakeTimers();
  const open = vi.fn().mockResolvedValue(pending);
  const close = vi.fn();
  const update = vi.fn();
  const events = channel();
  const result = openPreparedDownload({ open, close, watch: events.watch }, options, { progress: update });
  await vi.advanceTimersByTimeAsync(65_000);
  expect(update).toHaveBeenCalledWith(progress);
  expect(open).toHaveBeenCalledTimes(1);
  open.mockResolvedValue(file);
  events.send(false);
  events.send(true);
  await expect(result).resolves.toEqual(file);
  expect(events.stop).toHaveBeenCalledOnce();
  expect(open).toHaveBeenLastCalledWith({ ...options, preparationId: pending.preparationId });
  expect(open).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();
});

it('does not issue another request while waiting for the completion event', async () => {
  vi.useFakeTimers();
  const open = vi.fn().mockResolvedValueOnce(pending).mockReturnValue(new Promise(() => {}));
  const controller = new AbortController();
  const result = openPreparedDownload({ open, close: vi.fn().mockResolvedValue(null), watch: channel().watch }, options,
    { signal: controller.signal });
  const rejected = expect(result).rejects.toBeInstanceOf(DownloadCancelled);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(open).toHaveBeenCalledTimes(1);
  controller.abort();
  await rejected;
});

it('cancels promptly during compression and releases the pending job', async () => {
  vi.useFakeTimers();
  const close = vi.fn().mockResolvedValue(null);
  const controller = new AbortController();
  const events = channel();
  const result = openPreparedDownload({ open: vi.fn().mockResolvedValue(pending), close, watch: events.watch }, options,
    { signal: controller.signal });
  const rejected = expect(result).rejects.toBeInstanceOf(DownloadCancelled);
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await rejected;
  expect(close).toHaveBeenCalledWith('task', pending.preparationId);
  expect(events.stop).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([pending, file])('releases a late reply after cancelling the first request', async reply => {
  let resolve!: (value: typeof reply) => void;
  const open = vi.fn(() => new Promise<typeof reply>(done => { resolve = done; }));
  const close = vi.fn().mockResolvedValue(null);
  const controller = new AbortController();
  const result = openPreparedDownload({ open, close }, options, { signal: controller.signal });
  const rejected = expect(result).rejects.toBeInstanceOf(DownloadCancelled);
  controller.abort();
  await rejected;
  resolve(reply);
  await Promise.resolve();
  expect(close).toHaveBeenCalledWith('task', 'preparationId' in reply ? reply.preparationId : reply.id);
});

it('accepts ordinary files and older hosts without polling', async () => {
  const request = vi.fn().mockResolvedValue(file);
  await expect(projectDownloads(request).open(options)).resolves.toEqual(file);
  expect(request).toHaveBeenCalledOnce();
  expect(request).toHaveBeenCalledWith(expect.objectContaining({ prepare: false, operation: 'downloadOpen' }));
});

it('reports single-file bytes and empty-folder progress accurately', () => {
  expect(archivePercent(progress)).toBe(50);
  expect(archivePercent({ ...progress, phase: 'scanning' })).toBeUndefined();
  expect(archivePercent({ ...progress, totalBytes: 0, processedBytes: 0, totalFiles: 0 })).toBe(100);
});

it('releases the job after a failed archive claim', async () => {
  vi.useFakeTimers();
  const open = vi.fn().mockResolvedValueOnce(pending).mockRejectedValueOnce(new Error('offline'));
  const close = vi.fn().mockResolvedValue(null);
  const events = channel();
  const result = expect(openPreparedDownload({ open, close, watch: events.watch }, options)).rejects.toThrow('offline');
  await vi.advanceTimersByTimeAsync(0);
  events.send(true);
  await result;
  expect(close).toHaveBeenCalledWith('task', pending.preparationId);
});

it('closes a legacy preparation once and switches to the blocking open contract', async () => {
  const open = vi.fn().mockResolvedValueOnce({ ...pending, push: undefined }).mockResolvedValueOnce(file);
  const close = vi.fn().mockResolvedValue(null);
  await expect(openPreparedDownload({ open, close, watch: channel().watch }, options)).resolves.toEqual(file);
  expect(open).toHaveBeenLastCalledWith({ ...options, prepare: false });
  expect(open).toHaveBeenCalledTimes(2);
  expect(close).toHaveBeenCalledExactlyOnceWith(options.transferId, pending.preparationId);
});

it('closes a disconnected preparation without opening a second job', async () => {
  vi.useFakeTimers();
  const open = vi.fn().mockResolvedValueOnce(pending);
  const close = vi.fn().mockResolvedValue(null);
  const events = channel();
  const result = expect(openPreparedDownload({ open, close, watch: events.watch }, options)).rejects.toThrow();
  await vi.advanceTimersByTimeAsync(0);
  events.offline();
  await result;
  expect(open).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledExactlyOnceWith(options.transferId, pending.preparationId);
});
