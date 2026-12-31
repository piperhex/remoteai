import type { GuiState, QueuedMessage } from '../../../../../shared/conversation/types';
import { mergeQueue } from './queueMerge';

export interface QueueSnapshot { revision: number; threads: GuiState['queued'] }
export interface QueueStorage {
  read(): Promise<QueueSnapshot>;
  save(snapshot: QueueSnapshot): Promise<QueueSnapshot>;
}
const UNCERTAIN_MESSAGE = '上次发送结果尚未确认，请查看聊天后决定是否重发。';
const MAX_SAVE_ATTEMPTS = 3;

// Older snapshots and three-way merges can leave empty lists. Dispatch claims rely on message identity.
function pendingThreads(threads: GuiState['queued']): GuiState['queued'] {
  return Object.fromEntries(Object.entries(threads).filter(([, messages]) => messages.length));
}

/** Persist before acknowledging or dispatching. An interrupted dispatch requires a deliberate retry. */
export class QueueJournal {
  private snapshot: QueueSnapshot = { revision: 0, threads: {} };
  private desired: GuiState['queued'] = {};
  private publishing = false;
  private initialized = false;
  private loading?: Promise<void>;
  private writing: Promise<void> = Promise.resolve();
  private error?: unknown;
  constructor(private readonly storage: QueueStorage | undefined,
    private readonly restoreQueue: (queue: GuiState['queued']) => void, private readonly failed: (error: unknown) => void) {}

  restore() {
    return this.loading ??= this.load().catch(error => { this.loading = undefined; throw error; });
  }
  private async load() {
    if (this.storage) {
      const snapshot = await this.storage.read();
      this.snapshot = snapshot;
      const threads = Object.fromEntries(Object.entries(snapshot.threads).map(([id, messages]) => [id,
        messages.map((message): QueuedMessage => message.busy
          ? { ...message, busy: false, needsReview: true, error: UNCERTAIN_MESSAGE } : message)]));
      this.publish(threads);
    }
    this.initialized = true;
  }
  remember(threads: GuiState['queued']) {
    if (!this.storage || !this.initialized || (this.publishing && threads === this.desired)) return;
    this.desired = pendingThreads(threads);
    this.writing = this.writing.then(async () => {
      try {
        await this.persist();
        this.error = undefined;
      } catch (error) { this.error = error; this.failed(error); }
    });
  }
  private publish(threads: GuiState['queued']) {
    this.desired = pendingThreads(threads);
    this.publishing = true;
    try { this.restoreQueue(this.desired); }
    finally { this.publishing = false; }
  }
  async synchronize(revision?: number) {
    await this.restore();
    const read = this.writing.then(async () => {
      if (!this.storage || (revision !== undefined && revision <= this.snapshot.revision)) return;
      const latest = await this.storage.read();
      if (latest.revision === this.snapshot.revision) return;
      const merged = mergeQueue(this.snapshot.threads, this.desired, latest.threads);
      this.snapshot = latest;
      this.publish(merged);
    });
    this.writing = read.catch(error => { this.error = error; this.failed(error); });
    return read;
  }
  private async persist() {
    const storage = this.storage!;
    for (let attempt = 0; attempt < MAX_SAVE_ATTEMPTS; attempt++) {
      try {
        this.snapshot = await storage.save({ revision: this.snapshot.revision, threads: this.desired });
        return;
      } catch (error) {
        // Re-read instead of interpreting translated error text. A storage failure with an
        // unchanged revision remains a failure; only a newer snapshot permits reconciliation.
        const latest = await storage.read();
        if (latest.revision === this.snapshot.revision) throw error;
        const merged = mergeQueue(this.snapshot.threads, this.desired, latest.threads);
        this.snapshot = latest;
        this.publish(merged);
        if (attempt === MAX_SAVE_ATTEMPTS - 1) throw error;
      }
    }
  }
  async saved() {
    await this.restore();
    // Include writes queued during the previous save, not just the promise observed on entry.
    let pending: Promise<void>;
    do { pending = this.writing; await pending; } while (pending !== this.writing);
    if (this.error) throw this.error;
  }
}
