import { guiApi } from '../../../../../shared/conversation/api';
import { reduceEvent } from '../../../../../shared/conversation/events';
import { ConnectionRetryHistory } from '../../../../../shared/conversation/connectionRetryHistory';
import { pagedConversationSnapshot as conversation } from './conversationSnapshot';
import { trackProcessingApproval } from '../../../../../shared/conversation/processingApprovals';
import type { GuiEvent, GuiState, Thread, Turn } from '../../../../../shared/conversation/types';
import type { HistoryPage, HistoryWindow } from '../../../../../shared/remote-chat/historyPage';
import type { ThreadScrollPositions } from '../../../../../shared/chat/threadScrollPosition';
import { reconcileReadingPosition, type GuiReadingPosition } from './guiReadingPosition';

interface HistoryResponse { thread: Thread; page?: HistoryPage }

interface HistoryHost {
  getSnapshot: () => GuiState;
  patch: (state: Partial<GuiState>) => void;
  markRead: (id: string) => void;
  loaded: (id: string) => void;
  positions?: ThreadScrollPositions<GuiReadingPosition>;
}

/** Coordinate disk reads with live lifecycle events without retaining completed histories here. */
export class ConversationHistory {
  private reads = new Map<string, Promise<void>>();
  private events = new Map<string, GuiEvent[]>();
  private retries = new ConnectionRetryHistory();
  private older = new Map<string, { current: () => boolean; reading: Promise<Turn[] | undefined> }>();
  constructor(private host: HistoryHost) {}

  receive(event: GuiEvent) {
    this.retries.receive(event);
    const id = event.params.threadId ?? event.params.thread?.id;
    if (id && ['turn/started', 'turn/completed', 'turn/connectionRetry/cleared'].includes(event.method)) {
      this.events.get(id)?.push(event);
    }
  }

  private read(id: string, window: HistoryWindow) {
    return this.retries.read(id, () => guiApi.request<HistoryResponse>({ operation: 'read', threadId: id,
      window: { ...window, deferProcesses: true } }));
  }

  async select(id: string, current: () => boolean) {
    const before = this.host.getSnapshot().conversations[id];
    const reading = this.host.positions?.get(id);
    const start = before?.historyPage?.start;
    const { thread, page } = await this.read(id, { start });
    const state = this.host.getSnapshot();
    if (!current()) return;
    if (reading && reading === this.host.positions?.get(id)) {
      const next = reconcileReadingPosition(thread, reading, page?.start);
      if (!next) this.host.positions?.forget(id);
      else if (next !== reading) this.host.positions?.remember(id, next);
    }
    this.host.patch({ conversations: { ...state.conversations,
      [id]: { ...conversation(thread, state.conversations[id], before), historyPage: page } } });
    this.host.markRead(id);
    const latest = this.host.getSnapshot();
    this.host.patch(latest.approvals.reduce(trackProcessingApproval, latest));
    this.host.loaded(id);
  }

  loadOlder(id: string, current: () => boolean): Promise<Turn[] | undefined> {
    const pending = this.older.get(id);
    if (pending?.current()) return pending.reading;
    const reading = this.readOlder(id, current).finally(() => {
      if (this.older.get(id)?.reading === reading) this.older.delete(id);
    });
    this.older.set(id, { current, reading });
    return reading;
  }

  private async readOlder(id: string, current: () => boolean) {
    const previous = this.host.getSnapshot().conversations[id];
    if (!previous?.historyPage?.hasMore) return;
    const { thread, page } = await this.read(id, { start: previous.historyPage.start, older: true });
    if (!current()) return;
    const state = this.host.getSnapshot();
    const latest = state.conversations[id];
    if (!latest || thread.id !== id || latest.thread.id !== id
      || latest.historyPage?.start?.turnId !== previous.historyPage.start?.turnId
      || latest.historyPage?.start?.itemId !== previous.historyPage.start?.itemId) return;
    const loaded = { ...conversation(thread, latest, previous), historyPage: page };
    this.host.patch({ conversations: { ...state.conversations, [id]: loaded } });
    this.host.loaded(id);
    return loaded.turns;
  }

  loadRemote(id: string): Promise<void> {
    const pending = this.reads.get(id);
    if (pending) return pending;
    const reading = this.readRemote(id).finally(() => { this.reads.delete(id); this.events.delete(id); });
    this.reads.set(id, reading);
    return reading;
  }

  private async readRemote(id: string) {
    const before = this.host.getSnapshot().conversations[id];
    const events: GuiEvent[] = [];
    this.events.set(id, events);
    const { thread, page } = await this.read(id, { start: before?.historyPage?.start });
    const state = this.host.getSnapshot();
    // Lifecycle events received during the read are newer than its history response.
    if (state.conversations[id] !== before) return;
    const loaded = { ...state, conversations: { ...state.conversations,
      [id]: { ...conversation(thread, before, before), historyPage: page } } };
    this.host.patch(events.reduce(reduceEvent, loaded));
  }
}
