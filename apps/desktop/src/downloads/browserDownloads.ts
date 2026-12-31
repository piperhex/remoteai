import { invoke, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { listen } from '@tauri-apps/api/event';
import { downloadManager } from '../../../../shared/downloads/manager';
import { registerBrowserDownloads } from '../../../../shared/downloads/browserTasks';
import { copyText } from '../../../../shared/clipboard';
import { downloadUrl } from '../../../../shared/downloads/downloadUrl';
import { DownloadSpeed } from '../../../../shared/downloads/downloadSpeed';
import { uiText } from '../../../../shared/localization/uiText';
import type { DownloadTask } from '../../../../shared/downloads/types';
import { LOCAL_DOWNLOAD_OWNER } from './localGitDownloads';
import { BrowserRecovery } from './browserRecovery';
import { observeBrowserDownloads } from './nativeSynchronization';

export interface BrowserDownloadSnapshot {
  id: string; name: string; origin: string;
  status: 'paused' | 'downloading' | 'completed' | 'failed';
  received: number; size: number; createdAt: number; sequence: number;
  awaitingConfirmation: boolean; canResume: boolean;
  canCopyLink?: boolean;
  retryable?: boolean;
}

export type BrowserDownloadNotice = 'confirmation' | 'added' | 'confirmed' | 'failed';

export function browserDownloadTask(value: BrowserDownloadSnapshot): DownloadTask {
  const deviceName = value.origin && value.origin !== 'null'
    ? value.origin : uiText('client.configLabels.builtInBrowser');
  // WebView2 can leave the total unknown for data URLs even after reporting the final byte count.
  const size = value.status === 'completed' && value.size === 0 ? value.received : value.size;
  return { id: `browser-${value.id}`, name: value.name,
    source: { owner: LOCAL_DOWNLOAD_OWNER, deviceId: 'local', deviceName, scope: 'computer', path: value.name },
    status: value.status, received: value.received, size, createdAt: value.createdAt,
    completedAt: value.status === 'completed' ? Date.now() : undefined, message: snapshotMessage(value, false),
    browser: { id: value.id, sequence: value.sequence, canCopyLink: value.canCopyLink,
      awaitingConfirmation: value.awaitingConfirmation, canResume: value.canResume } };
}

export async function connectBrowserDownloads(notify: (notice: BrowserDownloadNotice) => void) {
  const seen = new Map<string, number>();
  const speeds = new Map<string, DownloadSpeed>();
  const removed = new Set<string>();
  const recovery = isHostedWebApp ? undefined : new BrowserRecovery(id =>
    invoke('browser_download_action', { id, action: 'autoRetry' }));
  const stale = ({ id, sequence }: BrowserDownloadSnapshot) =>
    removed.has(id) || (seen.get(id) ?? -1) >= sequence;
  let queue = Promise.resolve();
  const enqueue = (value: BrowserDownloadSnapshot) => {
    // Skip unchanged polls before queuing and recheck after any concurrent event was written.
    if (stale(value)) return;
    queue = queue.then(async () => {
      if (stale(value)) return;
      const first = !seen.has(value.id);
      const task = browserDownloadTask(value);
      const { id } = task;
      const previous = downloadManager.snapshot().find(task => task.id === id);
      if (previous?.status === 'completed' && task.status !== 'completed') {
        seen.set(value.id, value.sequence);
        return;
      }
      const recovering = recovery?.update(value);
      const speed = speeds.get(id) ?? new DownloadSpeed(value.received, Date.now());
      speeds.set(id, speed);
      if (recovering) { task.status = 'queued'; task.message = snapshotMessage(value, true); }
      if (value.status === 'completed' && previous?.completedAt) task.completedAt = previous.completedAt;
      if (value.status === 'downloading') task.bytesPerSecond = speed.sample(value.received, Date.now());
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
    if (action === 'copyLink') {
      const result = await invoke<string | null>('browser_download_action', { id, action });
      if (!isHostedWebApp) return;
      const url = downloadUrl(result);
      if (!url) throw new Error('client.downloads.browser.unavailable');
      return copyText(url);
    }
    if (action !== 'open' && action !== 'reveal') recovery?.cancel(id);
    if (action === 'remove') removed.add(id);
    try {
      if (action === 'remove') await queue;
      await invoke('browser_download_action', { id, action });
    } catch (error) { removed.delete(id); throw error; }
  });
  let unlisten: (() => void) | undefined;
  const stopObserving = observeBrowserDownloads(enqueue);
  const dispose = () => { stopObserving(); recovery?.dispose(); unlisten?.(); unregister(); };
  try {
    if (!isHostedWebApp) {
      unlisten = await listen<BrowserDownloadSnapshot>('browser-download', event => enqueue(event.payload));
    }
    const snapshots = await invoke<BrowserDownloadSnapshot[]>('browser_downloads');
    snapshots.forEach(enqueue);
  } catch (error) { dispose(); throw error; }
  return dispose;
}

function snapshotMessage(value: BrowserDownloadSnapshot, recovering: boolean) {
  if (recovering) return 'client.downloads.workspace.waitingRetry';
  if (value.awaitingConfirmation) return 'client.downloads.browser.warning';
  if (value.status !== 'failed') return '';
  return value.canResume ? 'client.downloads.browser.failed' : 'client.downloads.browser.unavailable';
}
