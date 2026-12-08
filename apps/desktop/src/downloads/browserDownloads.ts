import { invoke, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { listen } from '@tauri-apps/api/event';
import { downloadManager } from '../../../../shared/downloads/manager';
import { registerBrowserDownloads } from '../../../../shared/downloads/browserTasks';
import { DownloadSpeed } from '../../../../shared/downloads/downloadSpeed';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { LOCAL_DOWNLOAD_OWNER } from './localGitDownloads';
import { BrowserRecovery } from './browserRecovery';

export interface BrowserDownloadSnapshot {
  id: string; name: string; origin: string;
  status: 'paused' | 'downloading' | 'completed' | 'failed';
  received: number; size: number; createdAt: number; sequence: number;
  awaitingConfirmation: boolean; canResume: boolean;
  retryable?: boolean;
}

export type BrowserDownloadNotice = 'confirmation' | 'added' | 'confirmed' | 'failed';

export async function connectBrowserDownloads(notify: (notice: BrowserDownloadNotice) => void) {
  const seen = new Map<string, number>();
  const speeds = new Map<string, DownloadSpeed>();
  const removed = new Set<string>();
  const recovery = isHostedWebApp ? undefined : new BrowserRecovery(id =>
    invoke('browser_download_action', { id, action: 'autoRetry' }));
  let queue = Promise.resolve();
  const enqueue = (value: BrowserDownloadSnapshot) => {
    queue = queue.then(async () => {
      if (removed.has(value.id) || (seen.get(value.id) ?? -1) >= value.sequence) return;
      const first = !seen.has(value.id);
      const id = `browser-${value.id}`;
      const previous = downloadManager.snapshot().find(task => task.id === id);
      const recovering = recovery?.update(value);
      const speed = speeds.get(id) ?? new DownloadSpeed(value.received, Date.now());
      speeds.set(id, speed);
      const task: DownloadTask = { id, name: value.name,
        source: { owner: LOCAL_DOWNLOAD_OWNER, deviceId: 'local', deviceName: value.origin,
          scope: 'computer', path: value.name },
        status: recovering ? 'queued' : value.status, received: value.received, size: value.size, createdAt: value.createdAt,
        completedAt: value.status === 'completed' ? previous?.completedAt ?? Date.now() : undefined,
        bytesPerSecond: value.status === 'downloading' ? speed.sample(value.received, Date.now()) : undefined,
        message: snapshotMessage(value, !!recovering),
        browser: { id: value.id, sequence: value.sequence,
          awaitingConfirmation: value.awaitingConfirmation, canResume: value.canResume } };
      await downloadManager.updateBrowser(task);
      seen.set(value.id, value.sequence);
      if (first) notify(value.awaitingConfirmation ? 'confirmation' : 'added');
      else if (previous?.browser?.awaitingConfirmation && !value.awaitingConfirmation) notify('confirmed');
    }).catch(async () => {
      recovery?.cancel(value.id);
      // A transfer that cannot be tracked must not silently continue or remain deferred forever.
      await invoke('browser_download_action', { id: value.id, action: 'remove' })
        .catch(() => console.warn('Could not cancel an untracked browser download.'));
      notify('failed');
    });
  };
  const unregister = registerBrowserDownloads(async (id, action) => {
    if (action !== 'open' && action !== 'reveal') recovery?.cancel(id);
    if (action === 'remove') removed.add(id);
    try {
      if (action === 'remove') await queue;
      await invoke('browser_download_action', { id, action });
    } catch (error) { removed.delete(id); throw error; }
  });
  let unlisten: (() => void) | undefined;
  try {
    if (!isHostedWebApp) {
      unlisten = await listen<BrowserDownloadSnapshot>('browser-download', event => enqueue(event.payload));
    } else {
      let disposed = false;
      let timer: ReturnType<typeof setTimeout>;
      const poll = async () => {
        try { (await invoke<BrowserDownloadSnapshot[]>('browser_downloads')).forEach(enqueue); }
        catch { console.warn('Could not refresh browser downloads.'); }
        finally { if (!disposed) timer = setTimeout(() => void poll(), 1000); }
      };
      timer = setTimeout(() => void poll(), 1000);
      unlisten = () => { disposed = true; clearTimeout(timer); };
    }
    const snapshots = await invoke<BrowserDownloadSnapshot[]>('browser_downloads');
    snapshots.forEach(enqueue);
  } catch (error) { recovery?.dispose(); unlisten?.(); unregister(); throw error; }
  return () => { recovery?.dispose(); unlisten?.(); unregister(); };
}

function snapshotMessage(value: BrowserDownloadSnapshot, recovering: boolean) {
  if (recovering) return 'client.downloads.workspace.waitingRetry';
  if (value.awaitingConfirmation) return 'client.downloads.browser.warning';
  return value.status === 'failed' ? 'client.downloads.browser.failed' : '';
}
