import { toByteArray } from 'base64-js';
import { hasLocalBackend, isDesktopApp, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { saveHostedDownload } from './nativeSynchronization';
import { openBrowserDownload, readBrowserMapExport } from '../../../../shared/downloads/openDownload';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { downloadCommand } from './nativeApi';

export async function readDesktopMap(task: DownloadTask, signal: AbortSignal) {
  if (!hasLocalBackend) return readBrowserMapExport(task);
  const bytes = new Uint8Array(task.size);
  for (let offset = 0; offset < bytes.length;) {
    signal.throwIfAborted();
    const data = await downloadCommand<string>({
      action: 'readMapExport', id: task.id, owner: task.source.owner, offset,
    });
    const chunk = toByteArray(data);
    if (!chunk.length || offset + chunk.length > bytes.length) throw new Error('client.mindMap.fileError');
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return bytes;
}

export async function openDesktopDownload(task: DownloadTask) {
  if (isHostedWebApp) { await saveHostedDownload(task.id); return; }
  if (!isDesktopApp) return openBrowserDownload(task);
  await downloadCommand({ action: 'open', id: task.id });
}
export async function revealDesktopDownload(task: DownloadTask) {
  if (!isDesktopApp) throw new Error('Local file manager unavailable');
  await downloadCommand({ action: 'reveal', id: task.id });
}
