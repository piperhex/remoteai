import type { DownloadTransfer } from '../../../../shared/downloads/backend';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { downloadIconUrl } from '../../../../shared/downloads/fileIcon';
import { FILE_CHUNK_BYTES, validateFileInfo } from '../../../../shared/remote-chat/fileDownload';
import { checkDownloadSize } from '../../../../shared/remote-chat/policy';
import { downloadCommand } from './nativeApi';
import { nativeBulk } from './nativeBulk';

export async function nativeTransfer(options: DownloadTransfer) {
  const { client, signal, update, mode } = options;
  let task = options.task;
  const { scope, threadId, cwd, path, preview, gitCommit, attachment } = task.source;
  signal.throwIfAborted();
  const info = await client.open({ scope, threadId, cwd, path, preview, gitCommit, attachment, transferId: task.id }, {
    signal, progress: preparation => update({ ...task, status: 'preparing', preparation }),
  });
  try {
    validateFileInfo(info, mode?.(), client.checkSize);
    signal.throwIfAborted();
    task = { ...task, icon: downloadIconUrl(info.icon) };
    await client.bulk?.prepare?.(signal);
    if (client.bulk?.available()) return await nativeBulk({ ...options, task, bulk: client.bulk, info });
    task = await downloadCommand<DownloadTask>({ action: 'beginLegacy', task: { ...task,
      name: info.name, size: info.size, revision: info.revision, mimeType: info.mimeType, preparation: undefined } });
    update(task);
    while (task.received < task.size) {
      signal.throwIfAborted(); (client.checkSize ?? checkDownloadSize)(info.size, mode?.());
      const chunk = await client.read({ threadId: task.id, id: info.id, offset: task.received,
        length: Math.min(FILE_CHUNK_BYTES, task.size - task.received) });
      signal.throwIfAborted();
      task = await downloadCommand<DownloadTask>({ action: 'legacy', id: task.id, ...chunk });
      update(task);
    }
    signal.throwIfAborted();
    update({ ...task, status: 'verifying', bytesPerSecond: undefined });
    task = await downloadCommand<DownloadTask>({ action: 'put', task: { ...task, status: 'ready' } });
    update(task);
  } finally {
    if (typeof info?.id === 'string') await client.close(task.id, info.id)
      .catch(() => console.warn('Remote download handle will expire'));
  }
}
