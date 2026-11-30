import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { bulkCapability, type BulkClient, type BulkRequest } from '../../../../shared/remote-chat/bulkControl';
import { BULK_LIMITS, BulkError, bulkAssert } from '../../../../shared/remote-chat/bulkLimits';
import { bulkScheduler } from '../../../../shared/remote-chat/bulkScheduler';
import type { DownloadTransfer } from '../../../../shared/downloads/backend';
import type { DownloadTask } from '../../../../shared/downloads/types';
import type { FileInfo } from '../../../../shared/remote-chat/fileDownload';
import { downloadCommand } from './nativeApi';
import { NativeRecordPipe } from './nativeRecordPipe';
import { checkDownloadSize } from '../../../../shared/remote-chat/policy';

/** The WebRTC transport forwards opaque ciphertext; Rust owns decoding, assembly and durable acknowledgements. */
export async function nativeBulk(options: DownloadTransfer & { bulk: BulkClient; info: FileInfo }) {
  const { bulk, signal, info, update } = options;
  const epoch = randomUUID(), path = bulk.path(), transport = bulk.transport();
  bulkAssert(path && transport, 'PATH_UNAVAILABLE');
  const id = options.task.id;
  const opened = await bulk.open({ transferId: id, id: info.id, epoch, path,
    capability: bulkCapability('synced-file', transport.recordBytes) }, signal);
  let unsubscribe: (() => void) | undefined;
  let pipe: NativeRecordPipe | undefined;
  let failure: unknown;
  let acknowledge: ((received: number) => void) | undefined;
  let reject: ((error: unknown) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fail = (error: unknown) => { failure ??= error; reject?.(failure); };
  const abort = () => fail(new BulkError('CANCELLED'));
  const timeout = () => { clearTimeout(timer); timer = setTimeout(() => fail(new BulkError('PATH_UNAVAILABLE')),
    BULK_LIMITS.stallMs); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    bulkAssert(opened.transferId === id && opened.epoch === epoch && opened.path === path, 'INVALID_MANIFEST');
    const task = { ...options.task, name: info.name, size: info.size, mimeType: info.mimeType };
    const { pages } = await downloadCommand<{ pages: number }>({ action: 'beginBulk', task, manifest: opened.manifest });
    for (let page = 0; page < pages; page++) {
      signal.throwIfAborted();
      await downloadCommand({ action: 'page', id, page: await bulk.page(id, page) });
    }
    const cipher = await bulk.cipher({ transferId: id, manifestId: opened.manifest.manifestId, epoch });
    const material = cipher.receiverMaterial(); cipher.destroy();
    let current: DownloadTask;
    try { current = await downloadCommand({ action: 'startBulk', id, material: { ...material, key: [...material.key] } }); }
    finally { material.key.fill(0); }
    update(current);
    pipe = new NativeRecordPipe({ id, failed: fail, receipt: value => {
      timeout(); if (value.complete) acknowledge?.(value.received);
    } });
    unsubscribe = transport.listen(id, { epoch, path, recordBytes: opened.capability.recordBytes,
      failed: fail, record: pipe.record });
    while (true) {
      signal.throwIfAborted(); if (failure) throw failure;
      checkDownloadSize(current.size, options.mode?.());
      const request = await downloadCommand<BulkRequest | null>({ action: 'next', id });
      if (!request) break;
      const release = await bulkScheduler.reserve({ peer: bulk.peer, transfer: id,
        bytes: BULK_LIMITS.blockBytes, memory: BULK_LIMITS.blockBytes * 3, signal });
      try {
        const received = new Promise<number>((resolve, failure) => { acknowledge = resolve; reject = failure; });
        const outcome = received.then(value => ({ value }), error => ({ error }));
        timeout();
        await bulk.request(request);
        const result = await outcome;
        if ('error' in result) throw result.error;
        current = { ...current, received: result.value }; update(current);
      } finally { clearTimeout(timer); acknowledge = undefined; reject = undefined; release(); }
    }
    update({ ...current, status: 'verifying', bytesPerSecond: undefined });
    const ready = await downloadCommand<DownloadTask>({ action: 'put', task: { ...current, status: 'ready' } });
    update(ready);
  } finally {
    clearTimeout(timer); signal.removeEventListener('abort', abort); unsubscribe?.();
    await pipe?.close();
    await downloadCommand({ action: 'stop', id }).catch(() => console.warn('Download receiver cleanup failed'));
    await bulk.cancel(id, epoch).catch(() => console.warn('Download sender will expire'));
  }
}
