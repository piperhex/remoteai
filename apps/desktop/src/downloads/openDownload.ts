import { invoke, isTauri } from '@tauri-apps/api/core';
import { openBrowserDownload } from '../../../../shared/downloads/openDownload';
import { downloadContent } from '../../../../shared/downloads/storage';
import type { DownloadTask } from '../../../../shared/downloads/types';

const OPEN_CHUNK_BYTES = 4 * 1024 * 1024;
const preparedFiles = new Map<string, string>();
const runningActions = new Map<string, Promise<void>>();

export async function openDesktopDownload(task: DownloadTask) {
  if (!isTauri()) return openBrowserDownload(task);
  return performDesktopDownload(task, 'open');
}

export async function revealDesktopDownload(task: DownloadTask) {
  if (!isTauri()) throw new Error('Local file manager unavailable');
  return performDesktopDownload(task, 'reveal');
}

function performDesktopDownload(task: DownloadTask, action: 'open' | 'reveal') {
  const key = JSON.stringify([task.source.owner, task.id, task.createdAt, task.name, task.size,
    task.revision, task.manifest?.fileHash]);
  // Two clicks for the same snapshot share the prepared file, including open followed by reveal.
  const previous = runningActions.get(key) ?? Promise.resolve();
  const pending = previous.catch(() => {}).then(() => performFileAction({ task, action, key }));
  runningActions.set(key, pending);
  return pending.finally(() => {
    if (runningActions.get(key) === pending) runningActions.delete(key);
  });
}

async function performFileAction({ task, action, key }: {
  task: DownloadTask; action: 'open' | 'reveal'; key: string;
}) {
  const cachedId = preparedFiles.get(key);
  if (cachedId) {
    const reused = await invoke<string | null>('download_file_action', {
      request: { action: 'reuse', id: cachedId, reveal: action === 'reveal' },
    });
    if (reused) return;
    preparedFiles.delete(key);
  }
  // Downloads are verified before becoming ready. Opening only materializes their stored bytes.
  const blob = await downloadContent(task);
  const id = await invoke<string>('download_file_action', {
    request: { action: 'begin', name: task.name, size: blob.size },
  });
  try {
    for (let offset = 0; offset < blob.size; offset += OPEN_CHUNK_BYTES) {
      const bytes = await blob.slice(offset, offset + OPEN_CHUNK_BYTES).arrayBuffer();
      await invoke('download_file_write', bytes, { headers: { 'x-download-id': id } });
    }
    await invoke('download_file_action', { request: { action, id } });
    preparedFiles.set(key, id);
  } catch (error) {
    await invoke('download_file_action', { request: { action: 'cancel', id } })
      .catch(() => console.warn('Could not remove the temporary download.'));
    throw error;
  }
}
