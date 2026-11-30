import { complete, deleteDownload, listDownloads, openDownloadDatabase, result }
  from '../../../../shared/downloads/browserStorage';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { downloadBytes, downloadCommand } from './nativeApi';

const WRITE_BYTES = 4 * 1024 * 1024;

/** Read old cache entries once, in bounded chunks. Only remove bytes after Rust publishes the durable record. */
export async function migrateDownloads() {
  const native = await downloadCommand<(DownloadTask & { nativeImportPending?: boolean })[]>({ action: 'list' });
  const existing = new Map(native.map(task => [task.id, task]));
  if (indexedDB.databases && !(await indexedDB.databases())
    .some(database => database.name === 'codex-switch.web.downloads.v1')) return native;
  const tasks = await listDownloads();
  for (const task of tasks) {
    try {
      const found = existing.get(task.id);
      if (!found || found.nativeImportPending) await migrateTask(task);
      await deleteDownload(task.id);
    } catch {
      // A bad legacy record must not hide unrelated downloads or discard its recoverable bytes.
      const failed = { ...task, status: 'failed' as const,
        message: 'client.shared.downloadFailedCheckYourConnectionAndStorageThenTryAgain' };
      await downloadCommand({ action: 'put', task: failed });
    }
  }
  return downloadCommand<DownloadTask[]>({ action: 'list' });
}

async function migrateTask(task: DownloadTask) {
  await downloadCommand({ action: 'importBegin', task: { ...task, status: 'preparing' } });
  if (!task.browser && !task.sync) {
    const db = await openDownloadDatabase();
    let next = 0;
    for (;;) {
      const range = IDBKeyRange.bound([task.id, next], [task.id, Number.MAX_SAFE_INTEGER]);
      const transaction = db.transaction('chunks');
      const done = complete(transaction);
      const chunk = await result<{ offset: number; blob: Blob } | undefined>(transaction.objectStore('chunks').get(range));
      await done;
      if (!chunk) break;
      for (let offset = 0; offset < chunk.blob.size; offset += WRITE_BYTES) {
        await downloadBytes(task.id, await chunk.blob.slice(offset, offset + WRITE_BYTES).arrayBuffer(),
          chunk.offset + offset);
      }
      next = chunk.offset + Math.max(1, chunk.blob.size);
    }
  }
  await downloadCommand({ action: 'importEnd', task });
}
