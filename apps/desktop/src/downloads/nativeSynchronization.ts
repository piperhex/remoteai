import { invoke, hostedFetch } from '../../../../shared/platform/localBackend';
import { startHostedDownload, type HostedDownloadTicket } from '../../../../shared/platform/hostedDownload';
import type { DownloadSnapshot } from '../../../../shared/downloads/backend';
import type { BrowserDownloadSnapshot } from './browserDownloads';
import { downloadClientId } from './nativeApi';

const PAUSE_WAIT_MS = 35_000;
const POLL_INTERVAL_MS = 250;

type BrowserObserver = (item: BrowserDownloadSnapshot) => void;
const browserObservers = new Set<BrowserObserver>();

/** Reuse the host's single-flight refresh if delivery of a WebView notification is interrupted. */
export function observeBrowserDownloads(observer: BrowserObserver) {
  browserObservers.add(observer);
  return () => { browserObservers.delete(observer); };
}

function session<T>(operation: object): Promise<T> {
  return invoke('download_file_action', { request: { action: 'session', client: downloadClientId, operation } });
}

export const nativeDownloadSynchronization = {
  refresh: async (active: string[]) => {
    const [snapshot, browsers] = await Promise.all([
      session<DownloadSnapshot>({ action: 'snapshot', active }),
      invoke<BrowserDownloadSnapshot[]>('browser_downloads').catch(() => null),
    ]);
    for (const observer of browserObservers) browsers?.forEach(observer);
    const live = browsers && new Set(browsers.map(value => value.id));
    return { ...snapshot, tasks: snapshot.tasks.map(task => task.browser && task.status !== 'completed'
      && live && !live.has(task.browser.id) ? { ...task, status: 'failed' as const,
        browser: { ...task.browser, awaitingConfirmation: false, canResume: false },
        message: 'client.downloads.browser.unavailable' } : task) };
  },
  claim: (id: string) => session<boolean>({ action: 'claim', id }),
  release: (id: string) => session<void>({ action: 'release', id }),
  pause: async (id: string) => {
    const deadline = Date.now() + PAUSE_WAIT_MS;
    while (!await session<boolean>({ action: 'pause', id })) {
      if (Date.now() >= deadline) throw new Error('CONVERSATION_SYNC_CLOSED');
      await new Promise(resolve => setTimeout(resolve, POLL_INTERVAL_MS));
    }
  },
};

export async function saveHostedDownload(id: string) {
  const response = await hostedFetch('/__codex_switch__/files/managed-save', {
    method: 'POST', headers: { 'X-Download-Id': id },
  });
  if (!response.ok) throw new Error('STORAGE_FAILED');
  startHostedDownload(await response.json() as HostedDownloadTicket);
  return false;
}
