import { useEffect } from 'react';
import { observeHostedConnection } from '../../../../shared/conversation/webEvents';
import { listenGuiEvent } from '../../../../shared/conversation/backendEvents';
import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { hasLocalBackend, invoke, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { downloadManager } from '../../../../shared/downloads/manager';
import type { DownloadSnapshot } from '../../../../shared/downloads/backend';
import type { BrowserDownloadSnapshot } from './browserDownloads';
import { downloadClientId } from './nativeApi';
import { receiveDownloadSnapshot } from './nativeSynchronization';

interface Update { watchId: string; snapshot: DownloadSnapshot; browsers: BrowserDownloadSnapshot[] | null }
let pending = Promise.resolve();

/** The host owns lease renewal and sends the same snapshot to the local and LAN views. */
export function connectDownloadSynchronization() {
  if (!hasLocalBackend) return;
  let disposed = false;
  let replayed = false;
  let registeredAt = 0;
  let current: { watchId: string; connectionId?: string } | undefined;
  let stopObserving: (() => void) | undefined;
  const bootstrap = () => {
    if (disposed || replayed) return;
    replayed = true;
    void downloadManager.refresh().catch(() => console.warn('Could not load host downloads.'));
  };
  const register = (connectionId?: string) => {
    current = undefined;
    if (disposed || (isHostedWebApp && !connectionId)) return;
    const view = { watchId: randomUUID(), connectionId };
    current = view;
    pending = pending.then(async () => {
      if (!disposed && current === view) {
        registeredAt = downloadManager.claimRevision;
        await invoke('set_download_watch', { client: downloadClientId, enabled: true, ...view });
      }
    }).catch(() => { if (current === view) bootstrap(); });
  };
  const unsubscribe = listenGuiEvent<Update>('download-snapshot', update => {
    if (disposed || !current || current.watchId !== update?.watchId) return;
    const snapshot = receiveDownloadSnapshot(update.snapshot, update.browsers);
    void downloadManager.receiveHostSnapshot(snapshot, registeredAt)
      .catch(() => console.warn('Could not merge host downloads.'));
  }, {
    unavailable: bootstrap,
    ready() {
      if (isHostedWebApp) stopObserving = observeHostedConnection(register);
      else register();
    },
  });
  return () => {
    disposed = true;
    stopObserving?.();
    unsubscribe();
    const view = current;
    if (view) pending = pending.then(() => invoke<void>('set_download_watch', {
      client: downloadClientId, enabled: false, ...view,
    })).catch(() => { /* Closing the authenticated socket also retires its leases. */ });
  };
}

export function useDownloadSynchronization() {
  useEffect(connectDownloadSynchronization, []);
}
