import { beforeEach, expect, it, vi } from 'vitest';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { nativeTransfer } from './nativeTransfer';

const mock = vi.hoisted(() => ({ command: vi.fn(), content: vi.fn() }));
vi.mock('./nativeApi', () => ({ downloadCommand: mock.command }));
vi.mock('../../../../shared/downloads/browserStorage', () => ({ storeChunk: mock.content }));
const task: DownloadTask = { id: crypto.randomUUID(), name: 'file.bin', status: 'queued',
  size: 0, received: 0, message: '', createdAt: 0,
  source: { owner: 'local', deviceId: 'local', deviceName: 'PC', scope: 'computer', path: 'file.bin' } };
const info = { id: crypto.randomUUID(), name: 'file.bin', size: 4, revision: 'r1', mimeType: 'text/plain' };
beforeEach(() => {
  vi.resetAllMocks();
  mock.command.mockImplementation(async request => request.action === 'beginLegacy'
    ? { ...request.task, received: 0, status: 'downloading' } : request.action === 'legacy'
    ? { ...task, ...info, id: task.id, received: 4, status: 'downloading' } : request.task);
});
function options() {
  return { task, signal: new AbortController().signal, update: vi.fn(), mode: () => 'direct' as const,
    client: { open: vi.fn().mockResolvedValue(info), read: vi.fn().mockResolvedValue({ offset: 0, data: 'dGVzdA==' }),
      close: vi.fn().mockResolvedValue(undefined), browse: vi.fn() } };
}
it('forwards legacy payload untouched to Rust and waits for native finalization before ready', async () => {
  const value = options();
  let finish: () => void = () => {};
  const finalized = new Promise<void>(resolve => { finish = resolve; });
  mock.command.mockImplementationOnce(async request => ({ ...request.task, status: 'downloading' }))
    .mockImplementationOnce(async () => ({ ...task, ...info, id: task.id, received: 4, status: 'downloading' }))
    .mockImplementationOnce(async request => { await finalized; return { ...request.task, verified: true }; });
  const transfer = nativeTransfer(value);
  await vi.waitFor(() => expect(value.update).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'verifying' })));
  expect(value.update.mock.calls.some(([task]) => task.status === 'ready')).toBe(false);
  expect(mock.command).toHaveBeenCalledWith({ action: 'legacy', id: task.id, offset: 0, data: 'dGVzdA==' });
  expect(mock.content).not.toHaveBeenCalled();
  finish(); await transfer;
  expect(value.update).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ready', verified: true }));
  expect(value.client.close).toHaveBeenCalledWith(task.id, info.id);
});
it.each(['legacy', 'put'])('does not publish ready when native %s fails', async action => {
  const value = options();
  const original = mock.command.getMockImplementation()!;
  mock.command.mockImplementation(request => request.action === action
    ? Promise.reject(new Error('STORAGE_FAILED')) : original(request));
  await expect(nativeTransfer(value)).rejects.toThrow('STORAGE_FAILED');
  expect(value.update.mock.calls.some(([task]) => task.status === 'ready')).toBe(false);
  expect(value.client.close).toHaveBeenCalledOnce();
});
