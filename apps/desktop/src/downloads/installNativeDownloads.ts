import { installDownloadBackend } from '../../../../shared/downloads/backend';
import { isDesktopApp } from '../../../../shared/platform/localBackend';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { downloadBytes, downloadCommand } from './nativeApi';
import { migrateDownloads } from './migrateDownloads';
import { nativeTransfer } from './nativeTransfer';
import { DownloadCancelled } from '../../../../shared/remote-chat/fileDownload';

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

if (isDesktopApp) installDownloadBackend({
  list: migrateDownloads,
  store: task => downloadCommand({ action: 'put', task }),
  reset: task => downloadCommand({ action: 'reset', task }),
  remove: id => downloadCommand({ action: 'remove', id }),
  save: async task => {
    const saved = await downloadCommand<boolean>({ action: 'save', id: task.id });
    if (!saved) throw new DownloadCancelled();
    return true;
  },
  write, transfer: nativeTransfer,
});
