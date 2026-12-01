import { isDesktopApp, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { saveHostedDownload } from './nativeSynchronization';
import { openBrowserDownload } from '../../../../shared/downloads/openDownload';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { downloadCommand } from './nativeApi';

export async function openDesktopDownload(task: DownloadTask) {
  if (isHostedWebApp) { await saveHostedDownload(task.id); return; }
  if (!isDesktopApp) return openBrowserDownload(task);
  await downloadCommand({ action: 'open', id: task.id });
}
export async function revealDesktopDownload(task: DownloadTask) {
  if (!isDesktopApp) throw new Error('Local file manager unavailable');
  await downloadCommand({ action: 'reveal', id: task.id });
}
