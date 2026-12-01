import { useEffect } from 'react';
import { hasLocalBackend } from '../../../../shared/platform/localBackend';
import { downloadManager } from '../../../../shared/downloads/manager';

const REFRESH_INTERVAL_MS = 1000;

/** One request at a time; the host also renews this window's executing task leases. */
export function useDownloadSynchronization() {
  useEffect(() => {
    if (!hasLocalBackend) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try { await downloadManager.refresh(); }
      catch { console.warn('Could not refresh host downloads.'); }
      finally { if (!disposed) timer = setTimeout(() => void refresh(), REFRESH_INTERVAL_MS); }
    };
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, []);
}
