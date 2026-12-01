import { afterEach, expect, it, vi } from 'vitest';
import { openDesktopDownload, revealDesktopDownload } from './openDownload';
import type { DownloadTask } from '../../../../shared/downloads/types';
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), browser: vi.fn(), content: vi.fn(), native: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../../../../shared/platform/localBackend', () => ({ invoke: mocks.invoke, isHostedWebApp: false,
  get isDesktopApp() { return mocks.native; } }));
vi.mock('../../../../shared/downloads/openDownload', () => ({ openBrowserDownload: mocks.browser }));
vi.mock('../../../../shared/downloads/storage', () => ({ downloadContent: mocks.content }));
const task = { id: 'download-id', name: 'file.bin', size: 500_000_000 } as DownloadTask;
afterEach(() => { vi.resetAllMocks(); mocks.native = true; });
it.each(['open', 'reveal'] as const)('%s only launches the completed file by its persistent ID', async action => {
  await (action === 'open' ? openDesktopDownload : revealDesktopDownload)(task);
  expect(mocks.invoke).toHaveBeenCalledWith('download_file_action', { request: {
    action: 'owned', client: expect.any(String), request: { action, id: task.id },
  } });
  expect(mocks.content).not.toHaveBeenCalled();
});
it('reopening after module reload uses the same file without a memory cache', async () => {
  await openDesktopDownload(task); vi.resetModules();
  const restarted = await import('./openDownload');
  await restarted.revealDesktopDownload(task);
  expect(mocks.invoke).toHaveBeenLastCalledWith('download_file_action', { request: {
    action: 'owned', client: expect.any(String), request: { action: 'reveal', id: task.id },
  } });
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
});
it('missing files report failure without regenerating copies', async () => {
  mocks.invoke.mockRejectedValue('FILE_UNAVAILABLE');
  await expect(openDesktopDownload(task)).rejects.toMatchObject({ code: 'FILE_UNAVAILABLE' });
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  expect(mocks.content).not.toHaveBeenCalled();
});
it('web hosts retain browser opening', async () => {
  mocks.native = false; await openDesktopDownload(task);
  expect(mocks.browser).toHaveBeenCalledWith(task);
  expect(mocks.invoke).not.toHaveBeenCalled();
});
