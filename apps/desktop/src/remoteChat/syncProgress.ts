import { Channel, invoke } from '@tauri-apps/api/core';
import type { SyncHost, SyncTransfer } from '../../../../shared/conversation/sync/types';
import { syncAwait } from '../../../../shared/conversation/sync/abort';

export interface NativeSyncProgress { written: number; finished: boolean; error?: string; elapsedMs: number }
const INVALID = 'CONVERSATION_SYNC_INVALID';

function validate(frame: NativeSyncProgress, previous: number, size: number) {
  if (frame?.error) throw new Error(frame.error);
  if (!Number.isSafeInteger(frame?.written) || frame.written < previous || frame.written > size
    || typeof frame.finished !== 'boolean' || (frame.finished && frame.written !== size)) throw new Error(INVALID);
}

/** One final acknowledgement per remote endpoint. Older peers still recognize this request. */
export async function confirmSync(host: SyncHost, id: string, size: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const frame = await syncAwait(host.request<NativeSyncProgress>({
    action: 'nativePoll', id, waitForCompletion: true,
  }), signal);
  validate(frame, size, size);
  if (!frame.finished) throw new Error(INVALID);
}

export async function monitorSync(options: {
  signal: AbortSignal; offset: number; size: number; progress: SyncTransfer['progress'];
  id: string;
}) {
  options.signal.throwIfAborted();
  let previous = options.offset;
  let closed = false;
  let reporting = Promise.resolve();
  let fail!: (error: unknown) => void;
  const failure = new Promise<never>((_, reject) => { fail = reject; });
  const append = (frame: NativeSyncProgress) => {
    if (closed) return;
    reporting = reporting.then(async () => {
      if (closed) return;
      options.signal.throwIfAborted();
      validate(frame, previous, options.size);
      if (frame.written === previous) return;
      await options.progress(frame.written / options.size, frame.written - previous);
      previous = frame.written;
    });
    void reporting.catch(fail);
  };
  const channel = new Channel<NativeSyncProgress>();
  channel.onmessage = append;
  try {
    const watch = invoke<NativeSyncProgress>('codex_conversation_sync_native_watch', {
      id: options.id, onProgress: channel,
    });
    const result = await syncAwait(Promise.race([watch, failure]), options.signal);
    // The terminal return value supersedes any IPC delivery that is still in transit.
    channel.onmessage = () => {};
    append(result);
    await syncAwait(reporting, options.signal);
    if (!result.finished) throw new Error(INVALID);
  } finally {
    closed = true;
    channel.onmessage = () => {};
  }
}
