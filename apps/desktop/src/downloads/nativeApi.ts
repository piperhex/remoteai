import { invoke } from '@tauri-apps/api/core';
import { BulkError, bulkError } from '../../../../shared/remote-chat/bulkLimits';

function nativeError(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  const mapped = bulkError(code);
  return mapped.code === 'INTEGRITY_FAILED' && code !== 'INTEGRITY_FAILED'
    ? new BulkError('STORAGE_FAILED') : mapped;
}

export async function downloadCommand<T = void>(request: object): Promise<T> {
  try { return await invoke<T>('download_file_action', { request }); }
  catch (error) { throw nativeError(error); }
}
export async function downloadBytes(id: string, bytes: ArrayBuffer, offset?: number) {
  try {
    return await invoke<{ complete: boolean; received: number }>('download_file_write', bytes, {
      headers: { 'x-download-id': id, ...(offset === undefined ? {} : { 'x-download-offset': String(offset) }) },
    });
  } catch (error) { throw nativeError(error); }
}
