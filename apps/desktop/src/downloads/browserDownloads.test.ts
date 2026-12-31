import { beforeEach, expect, it, vi } from 'vitest';
import type { BrowserDownloadSnapshot } from './browserDownloads';
import type { BrowserDownloadAction } from '../../../../shared/downloads/browserTasks';
import type { DownloadTask } from '../../../../shared/downloads/types';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), update: vi.fn(async (_task: DownloadTask) => {}), unlisten: vi.fn(),
  hosted: false, copy: vi.fn(),
  snapshot: vi.fn((): DownloadTask[] => []),
  unregister: vi.fn(), listener: undefined as undefined | ((event: { payload: BrowserDownloadSnapshot }) => void),
  control: undefined as undefined | ((id: string, action: BrowserDownloadAction) => Promise<void>) }));
vi.mock('../../../../shared/platform/localBackend', () => ({
  invoke: mocks.invoke, get isHostedWebApp() { return mocks.hosted; },
}));
vi.mock('../../../../shared/clipboard', () => ({ copyText: mocks.copy }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async (_name, listener) => {
  mocks.listener = listener; return mocks.unlisten;
}) }));
vi.mock('../../../../shared/downloads/manager', () => ({ downloadManager: {
  updateBrowser: mocks.update, snapshot: mocks.snapshot,
} }));
vi.mock('../../../../shared/downloads/browserTasks', () => ({ registerBrowserDownloads: vi.fn(control => {
  mocks.control = control; return mocks.unregister;
}) }));
vi.mock('./localGitDownloads', () => ({ LOCAL_DOWNLOAD_OWNER: 'desktop-local' }));
import { browserDownloadTask, connectBrowserDownloads } from './browserDownloads';
import { nativeDownloadSynchronization } from './nativeSynchronization';
import { browserRetrySettings } from '../../../../shared/downloads/browserRetrySettings';

const snapshot = (sequence: number): BrowserDownloadSnapshot => ({ id: 'native', name: 'file.apk',
  origin: 'http://lan.test', createdAt: 1, status: 'downloading', received: sequence * 100, size: 1000,
  awaitingConfirmation: false, canResume: true, sequence });
beforeEach(() => { vi.clearAllMocks(); mocks.invoke.mockResolvedValue([]); mocks.update.mockResolvedValue(); });

it('writes a hosted download to the viewing browser clipboard only on request', async () => {
  mocks.hosted = true;
  const stop = await connectBrowserDownloads(vi.fn());
  try {
    expect(mocks.copy).not.toHaveBeenCalled();
    const url = 'https://files.test/report?token=abc%2Bdef&x=2&x=1';
    mocks.invoke.mockResolvedValueOnce(url);
    await mocks.control!('hosted', 'copyLink');
    expect(mocks.copy).toHaveBeenCalledExactlyOnceWith(url);
    for (const invalid of [null, 'file:///private', 'https://user:pass@example.test/']) {
      mocks.invoke.mockResolvedValueOnce(invalid);
      await expect(mocks.control!('hosted', 'copyLink')).rejects.toThrow('client.downloads.browser.unavailable');
    }
    expect(mocks.copy).toHaveBeenCalledTimes(1);
  } finally { stop(); mocks.hosted = false; }
});

it('copies by task ID without interrupting recovery or disclosing signed URLs in task metadata', async () => {
  vi.useFakeTimers();
  const settings = vi.spyOn(browserRetrySettings, 'read').mockReturnValue({ maxRetries: 2, intervalSeconds: 3 });
  const stop = await connectBrowserDownloads(vi.fn());
  try {
    mocks.listener!({ payload: { ...snapshot(1), status: 'failed', retryable: true, canCopyLink: true } });
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.update.mock.lastCall?.[0].browser).toMatchObject({ id: 'native', canCopyLink: true });
    await mocks.control!('native', 'copyLink');
    expect(mocks.invoke).toHaveBeenCalledWith('browser_download_action', { id: 'native', action: 'copyLink' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.invoke).toHaveBeenCalledWith('browser_download_action', { id: 'native', action: 'autoRetry' });
  } finally { stop(); settings.mockRestore(); vi.useRealTimers(); }
});

it('automatically resumes only recoverable interruptions and keeps manual pauses and confirmations', async () => {
  vi.useFakeTimers();
  const settings = vi.spyOn(browserRetrySettings, 'read').mockReturnValue({ maxRetries: 2, intervalSeconds: 3 });
  const stop = await connectBrowserDownloads(vi.fn());
  try {
    const failed = { ...snapshot(1), status: 'failed' as const, retryable: true };
    const event = (value: BrowserDownloadSnapshot) => mocks.listener!({ payload: value });
    event(failed);
    await vi.advanceTimersByTimeAsync(2999);
    expect(mocks.update.mock.lastCall?.[0].status).toBe('queued');
    expect(mocks.invoke).not.toHaveBeenCalledWith('browser_download_action', expect.anything());
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.invoke).toHaveBeenCalledWith('browser_download_action', { id: 'native', action: 'autoRetry' });
    event({ ...failed, sequence: 2 });
    await vi.advanceTimersByTimeAsync(3000);
    event({ ...failed, sequence: 3 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.update.mock.lastCall?.[0].status).toBe('failed');
    expect(mocks.invoke.mock.calls.filter(([name]) => name === 'browser_download_action')).toHaveLength(2);
    event({ ...failed, sequence: 4, awaitingConfirmation: true });
    event({ ...failed, sequence: 5, status: 'paused' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(mocks.invoke.mock.calls.filter(([name]) => name === 'browser_download_action')).toHaveLength(2);
  } finally { stop(); settings.mockRestore(); vi.useRealTimers(); }
});

it('ignores a stale startup snapshot when a newer native progress event arrived first', async () => {
  mocks.invoke.mockImplementationOnce(async () => {
    mocks.listener!({ payload: snapshot(3) }); return [snapshot(1)];
  });
  const stop = await connectBrowserDownloads(vi.fn());
  await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(1));
  expect(mocks.update.mock.calls[0][0]).toMatchObject({ received: 300, status: 'downloading' });
  stop(); expect(mocks.unlisten).toHaveBeenCalled(); expect(mocks.unregister).toHaveBeenCalled();
});

it('ignores queued and late progress after the user removes a download', async () => {
  const stop = await connectBrowserDownloads(vi.fn());
  mocks.listener!({ payload: snapshot(1) });
  await mocks.control!('native', 'remove');
  mocks.listener!({ payload: snapshot(2) });
  await Promise.resolve(); await Promise.resolve();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.invoke).toHaveBeenCalledWith('browser_download_action', { id: 'native', action: 'remove' });
  stop();
});

it('recovers a missed completion from the normal host refresh only once and stops on unmount', async () => {
  const progress = { ...snapshot(1), name: 'report.xlsx', size: 45828, received: 45828,
    canResume: false, canCopyLink: true };
  const finished = { ...progress, status: 'completed' as const, sequence: 2 };
  const notify = vi.fn();
  mocks.invoke.mockResolvedValueOnce([progress]);
  const stop = await connectBrowserDownloads(notify);
  await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledOnce());
  expect(mocks.update.mock.calls[0][0].status).toBe('downloading');
  mocks.invoke.mockImplementation(async name => name === 'browser_downloads' ? [finished] :
    { tasks: [mocks.update.mock.calls[0][0]], activeIds: [], pauseIds: [] });
  await nativeDownloadSynchronization.refresh([]);
  await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledTimes(2));
  expect(mocks.update.mock.calls[1][0]).toMatchObject({
    status: 'completed', message: '', received: 45828, browser: { sequence: 2, canResume: false, canCopyLink: true },
  });
  await mocks.control!('native', 'copyLink');
  expect(mocks.invoke).toHaveBeenCalledWith('browser_download_action', { id: 'native', action: 'copyLink' });
  mocks.listener!({ payload: finished });
  await nativeDownloadSynchronization.refresh([]);
  stop();
  finished.sequence++;
  await nativeDownloadSynchronization.refresh([]);
  expect(mocks.update).toHaveBeenCalledTimes(2);
  expect(notify).toHaveBeenCalledOnce();
});

it('uses the final byte count for an unknown total only after the browser confirms completion', () => {
  const progress = { ...snapshot(1), size: 0, received: 45828 };
  expect(browserDownloadTask(progress).size).toBe(0);
  expect(browserDownloadTask({ ...progress, status: 'failed' }).size).toBe(0);
  expect(browserDownloadTask({ ...progress, status: 'completed' }).size).toBe(45828);
});

it('shows the same single interruption hint as a restored task when the controller is gone', () => {
  const failed = { ...snapshot(2), status: 'failed' as const, canResume: false };
  expect(browserDownloadTask(failed).message).toBe('client.downloads.browser.unavailable');
  expect(browserDownloadTask({ ...failed, canResume: true }).message).toBe('client.downloads.browser.failed');
  expect(browserDownloadTask({ ...failed, awaitingConfirmation: true }).message).toBe('client.downloads.browser.warning');
});

it('keeps a restored file complete when the native list still contains old progress', async () => {
  const restored = browserDownloadTask({ ...snapshot(1), status: 'completed', received: 1000, canResume: false });
  mocks.snapshot.mockReturnValueOnce([restored]);
  mocks.invoke.mockResolvedValueOnce([snapshot(1), { ...snapshot(1), id: 'other' }]);
  const notify = vi.fn();
  const stop = await connectBrowserDownloads(notify);
  try {
    await vi.waitFor(() => expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ id: 'browser-other' })));
    expect(mocks.update).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledOnce();
  } finally { stop(); }
});

it('cancels an untracked native transfer if storing its task fails', async () => {
  mocks.update.mockRejectedValueOnce(new Error('Storage full'));
  const stop = await connectBrowserDownloads(vi.fn());
  mocks.listener!({ payload: snapshot(1) });
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('browser_download_action',
    { id: 'native', action: 'remove' }));
  stop();
});
