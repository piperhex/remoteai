import { browserRetrySettings } from '../../../../shared/downloads/browserRetrySettings';
import { DownloadRetry } from '../../../../shared/remote-chat/downloadRetry';
import type { BrowserDownloadSnapshot } from './browserDownloads';

/** Only the native main window schedules recovery for a WebView-owned transfer. */
export class BrowserRecovery {
  private readonly budget = new DownloadRetry();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private disposed = false;

  constructor(private readonly resume: (id: string) => Promise<void>) {}

  update(item: BrowserDownloadSnapshot) {
    if (this.disposed) return false;
    const { id, status } = item;
    if (status !== 'failed' || !item.retryable || !item.canResume || item.awaitingConfirmation) {
      this.cancel(id, status !== 'downloading');
      return false;
    }
    if (this.timers.has(id)) return true;
    const delay = this.budget.next(id, browserRetrySettings.read());
    if (delay === undefined) return false;
    this.timers.set(id, setTimeout(() => {
      this.timers.delete(id);
      void this.resume(id).catch(() => console.warn('Could not resume interrupted browser download.'));
    }, delay));
    return true;
  }

  cancel(id: string, reset = true) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    if (reset) this.budget.clear(id);
  }

  dispose() {
    this.disposed = true;
    for (const id of this.timers.keys()) this.cancel(id);
  }
}
