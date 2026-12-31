import { invoke, hostedFetch } from '../../../../shared/platform/localBackend';
import { startHostedDownload, type HostedDownloadTicket } from '../../../../shared/platform/hostedDownload';
import type { DownloadSnapshot } from '../../../../shared/downloads/backend';
import type { BrowserDownloadSnapshot } from './browserDownloads';
import { downloadClientId } from './nativeApi';

const PAUSE_WAIT_MS = 35_000;
const releases = new Set<(active: string[]) => void>();

type BrowserObserver = (item: BrowserDownloadSnapshot) => void;
const browserObservers = new Set<BrowserObserver>();

/** The same browser checkpoints arrive from a host push or an explicit refresh. */
export function observeBrowserDownloads(observer: BrowserObserver) {
  browserObservers.add(observer);
  return () => { browserObservers.delete(observer); };
}

function session<T>(operation: object): Promise<T> {
  return invoke('download_file_action', { request: { action: 'session', client: downloadClientId, operation } });
}

export function receiveDownloadSnapshot(snapshot: DownloadSnapshot, browsers: BrowserDownloadSnapshot[] | null) {
  for (const released of releases) released(snapshot.activeIds);
  for (const observer of browserObservers) browsers?.forEach(observer);
  const live = browsers && new Set(browsers.map(value => value.id));
  return { ...snapshot, tasks: snapshot.tasks.map(task => task.browser && task.status !== 'completed'
    && live && !live.has(task.browser.id) ? { ...task, status: 'failed' as const,
      browser: { ...task.browser, awaitingConfirmation: false, canResume: false },
      message: 'client.downloads.browser.unavailable' } : task) };
}

/** Register before requesting the pause. A release can be pushed before the RPC returns. */
async function pause(id: string) {
  let released!: (active: string[]) => void;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = new Promise<void>(resolve => {
    released = active => { if (!active.includes(id)) resolve(); };
    releases.add(released);
  });
  try {
    if (await session<boolean>({ action: 'pause', id })) return;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('CONVERSATION_SYNC_CLOSED')), PAUSE_WAIT_MS);
    });
    await Promise.race([done, deadline]);
  } finally {
    clearTimeout(timer);
    releases.delete(released);
  }
}

export const nativeDownloadSynchronization = {
  refresh: async (active: string[]) => {
    const [snapshot, browsers] = await Promise.all([
      session<DownloadSnapshot>({ action: 'snapshot', active }),
      invoke<BrowserDownloadSnapshot[]>('browser_downloads').catch(() => null),
    ]);
    return receiveDownloadSnapshot(snapshot, browsers);
  },
  claim: (id: string) => session<boolean>({ action: 'claim', id }),
  release: (id: string) => session<void>({ action: 'release', id }),
  pause,
};

export async function saveHostedDownload(id: string) {
  const response = await hostedFetch('/__codex_switch__/files/managed-save', {
    method: 'POST', headers: { 'X-Download-Id': id },
  });
  if (!response.ok) throw new Error('STORAGE_FAILED');
  startHostedDownload(await response.json() as HostedDownloadTicket);
  return false;
}
