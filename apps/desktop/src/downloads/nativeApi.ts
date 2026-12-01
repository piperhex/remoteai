import { invoke as invokeTauri } from '@tauri-apps/api/core';
import { invoke, hostedFetch, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { BulkError, bulkError } from '../../../../shared/remote-chat/bulkLimits';

export const downloadClientId = randomUUID();

function nativeError(error: unknown) {
  const code = error instanceof Error ? error.message : String(error);
  const mapped = bulkError(code);
  return mapped.code === 'INTEGRITY_FAILED' && code !== 'INTEGRITY_FAILED'
    ? new BulkError('STORAGE_FAILED') : mapped;
}

export async function downloadCommand<T = void>(request: object): Promise<T> {
  try { return await invoke<T>('download_file_action', {
    request: { action: 'owned', client: downloadClientId, request },
  }); }
  catch (error) { throw nativeError(error); }
}
export async function downloadBytes(id: string, bytes: ArrayBuffer, offset?: number) {
  try {
    const headers = { 'x-download-id': id, 'x-download-client': downloadClientId,
      ...(offset === undefined ? {} : { 'x-download-offset': String(offset) }) };
    if (isHostedWebApp) {
      const response = await hostedFetch('/__codex_switch__/files/managed-write', { method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/octet-stream' }, body: bytes });
      if (!response.ok) throw new BulkError('STORAGE_FAILED');
      return await response.json() as { complete: boolean; received: number };
    }
    return await invokeTauri<{ complete: boolean; received: number }>('download_file_write', bytes, {
      headers,
    });
  } catch (error) { throw nativeError(error); }
}
