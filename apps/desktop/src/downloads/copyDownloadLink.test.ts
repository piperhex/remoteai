import { afterEach, expect, it, vi } from 'vitest';
import { copyText } from '../../../../shared/clipboard';
import { canCopyDownloadLink, copyDownloadLink } from '../../../../shared/downloads/copyDownloadLink';
import { registerBrowserDownloads } from '../../../../shared/downloads/browserTasks';
import { downloadUrl } from '../../../../shared/downloads/downloadUrl';
import type { DownloadTask } from '../../../../shared/downloads/types';

vi.mock('../../../../shared/clipboard', () => ({ copyText: vi.fn() }));

const task: DownloadTask = {
  id: 'report', name: 'report.pdf', status: 'completed', size: 80, received: 80, createdAt: 1, message: '',
  source: { owner: 'self', deviceId: 'local', deviceName: 'https://example.test', scope: 'computer',
    path: 'https://example.test/not-a-download' },
};
const link = 'https://example.test/a%2Fb?signature=ab%2B3&x=2&x=1';
afterEach(() => vi.clearAllMocks());

it.each([undefined, '', 'generated:', 'blob:https://example.test/uuid', 'data:text/plain,hello', 'file:///file',
  'https://user:pass@example.test/file', 'https://user@example.test', 'https:///x', 'https://', 'http://bad host/',
  'http://site/file\nexample', '/relative', 'C:/report.pdf', 'javascript:alert(1)'])(
  'never substitutes paths, origins or generated resources for a download URL (%s)', async website => {
    expect(downloadUrl(website)).toBeUndefined();
    expect(canCopyDownloadLink({ ...task, website })).toBe(false);
    expect(await copyDownloadLink({ ...task, website })).toBe(false);
    expect(copyText).not.toHaveBeenCalled();
  });

it('copies the exact original request, independent of progress, saving and retry status', async () => {
  for (const status of ['queued', 'downloading', 'paused', 'failed', 'ready', 'saving', 'completed'] as const) {
    const item = { ...task, status, website: link + '#viewer' };
    expect(canCopyDownloadLink(item)).toBe(true);
    expect(await copyDownloadLink(item)).toBe(true);
    expect(copyText).toHaveBeenLastCalledWith(link);
    expect(item.status).toBe(status);
  }
  expect(copyText).toHaveBeenCalledTimes(7);
});

it('leaves a pending HTTP download blocked and does not show a false success if copying fails', async () => {
  const control = vi.fn().mockRejectedValue(new Error('private error'));
  const stop = registerBrowserDownloads(control);
  const browser = { id: 'id', awaitingConfirmation: true, canResume: true };
  try {
    expect(canCopyDownloadLink({ ...task, browser })).toBe(false);
    const item = { ...task, status: 'paused' as const, browser: { ...browser, canCopyLink: true } };
    await expect(copyDownloadLink(item)).rejects.toThrow('private error');
    expect(control).toHaveBeenCalledExactlyOnceWith('id', 'copyLink');
    expect(item.browser.awaitingConfirmation).toBe(true);
    expect(copyText).not.toHaveBeenCalled();
  } finally { stop(); }
});
