import { installDownloadBackend } from '../../../../shared/downloads/backend';
import { hasLocalBackend, isHostedWebApp } from '../../../../shared/platform/localBackend';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { downloadBytes, downloadCommand } from './nativeApi';
import { migrateDownloads } from './migrateDownloads';
import { nativeTransfer } from './nativeTransfer';
import { DownloadCancelled } from '../../../../shared/remote-chat/fileDownload';
import { nativeDownloadSynchronization, saveHostedDownload } from './nativeSynchronization';

const WRITE_BYTES = 4 * 1024 * 1024;
async function write(task: DownloadTask, offset: number, data: string | Blob) {
  if (typeof data === 'string') {
    await downloadCommand({ action: 'legacy', id: task.id, offset, data });
    return;
  }
  for (let start = 0; start < data.size; start += WRITE_BYTES) {
    await downloadBytes(task.id, await data.slice(start, start + WRITE_BYTES).arrayBuffer(), offset + start);
  }
  await downloadCommand({ action: 'put', task });
}

if (hasLocalBackend) installDownloadBackend({
  ...nativeDownloadSynchronization,
  list: migrateDownloads,
  store: task => downloadCommand({ action: 'put', task }),
  icon: id => downloadCommand({ action: 'icon', id }),
  reset: task => downloadCommand({ action: 'reset', task }),
  remove: id => downloadCommand({ action: 'remove', id }),
  save: async task => {
    if (isHostedWebApp) return saveHostedDownload(task.id);
    const saved = await downloadCommand<boolean>({ action: 'save', id: task.id });
    if (!saved) throw new DownloadCancelled();
    return true;
  },
  write, transfer: nativeTransfer,
});
