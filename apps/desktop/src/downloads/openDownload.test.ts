import { afterEach, expect, it, vi } from 'vitest';
import { openDesktopDownload, readDesktopMap, revealDesktopDownload } from './openDownload';
import type { DownloadTask } from '../../../../shared/downloads/types';
const mocks = vi.hoisted(() => ({ invoke: vi.fn(), browser: vi.fn(), content: vi.fn(), native: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../../../../shared/platform/localBackend', () => ({ invoke: mocks.invoke, isHostedWebApp: false,
  get hasLocalBackend() { return mocks.native; },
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

const map = { ...task, source: { owner: 'alice' }, name: 'map.rmind', size: 4 } as DownloadTask;
it('reads managed maps by owner and ID with exact offsets and no file paths', async () => {
  mocks.invoke.mockResolvedValueOnce('AAE=').mockResolvedValueOnce('Av8=');
  const bytes = await readDesktopMap(map, new AbortController().signal);
  expect([...bytes]).toEqual([0, 1, 2, 255]);
  expect(mocks.invoke.mock.calls.map(call => call[1].request.request)).toEqual([0, 2].map(offset => ({
    action: 'readMapExport', id: map.id, owner: 'alice', offset,
  })));
});
it.each(['', 'AAECAwQ='])('rejects an empty or overlong map chunk', async data => {
  mocks.invoke.mockResolvedValueOnce(data);
  await expect(readDesktopMap(map, new AbortController().signal)).rejects.toThrow('client.mindMap.fileError');
  expect(mocks.invoke).toHaveBeenCalledOnce();
});
it('stops requesting chunks when the map view has closed', async () => {
  const controller = new AbortController();
  mocks.invoke.mockImplementationOnce(async () => { controller.abort(); return 'AAE='; });
  await expect(readDesktopMap(map, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(mocks.invoke).toHaveBeenCalledOnce();
});
