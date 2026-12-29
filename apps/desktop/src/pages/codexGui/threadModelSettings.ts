import { resolveModelSelection, type ModelSelection } from "../../../../../shared/conversation/modelSelection";
import type { AccessMode } from "../../../../../shared/conversation/types";
import type { ComposerState } from "./preferences";
import { appendModelChange, type PendingModelChange } from "./liveModelNotice";

type SettingsEdit = ModelSelection & { access?: AccessMode };

export interface ModelSettingsSnapshot {
  access?: AccessMode;
  threadId: string | null;
  selection: ModelSelection | null;
  revision: number;
  liveUpdate?: "applied" | "nextTurn" | "failed";
}
export interface ModelSettingsApi {
  read: (threadId: string | null) => Promise<ModelSettingsSnapshot>;
  write: (threadId: string | null, selection: SettingsEdit) => Promise<ModelSettingsSnapshot>;
  subscribe: (receive: (snapshot: ModelSettingsSnapshot) => void) => Promise<() => void>;
}
interface Host {
  getSnapshot: () => ComposerState;
  patch: (patch: Partial<ComposerState>) => void;
  updateQueue: (threadId: string, selection: SettingsEdit) => void;
  report: (error: unknown) => void;
}
const EMPTY_SELECTION: ModelSelection = { model: "", effort: "" };
const SYNC_ERROR = "模型设置暂未同步，请重新连接后重试。";

/** Keeps independent choices, serializes slider saves, and rejects stale reads and events. */
export class ThreadModelSettings {
  private api?: ModelSettingsApi;
  private generation = 0;
  private subscription?: Promise<void>;
  private stopSubscription?: () => void;
  private entries = new Map<string | null, ModelSettingsSnapshot>();
  private defaults = new Map<string | null, ModelSelection>();
  private edits = new Map<string | null, number>();
  private reading = new Map<string | null, Promise<void>>();
  private writing = new Map<string | null, Promise<void>>();
  private dirty = new Map<string | null, SettingsEdit>();
  private deferred = new Map<string | null, ModelSettingsSnapshot>();
  private failed = new Set<string | null>();
  private listeners = new Set<() => void>();
  private notifying = new Map<string | null, PendingModelChange>();
  constructor(private host: Host) {}

  watch(listener: () => void) {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  loading(threadId: string | null): boolean {
    return Boolean(this.api && !this.stopSubscription) || this.reading.has(threadId)
      || this.writing.has(threadId) || this.dirty.has(threadId) || this.failed.has(threadId);
  }

  /** Remote callers wait for the same persisted selection without switching the PC's conversation. */
  async ready(threadId: string | null): Promise<ModelSelection> {
    const generation = this.generation;
    try { await this.subscribe(); } catch { throw new Error(SYNC_ERROR); }
    if (this.failed.has(threadId) && this.dirty.has(threadId)) {
      this.failed.delete(threadId); this.save(threadId);
    }
    await this.load(threadId);
    while (this.writing.has(threadId)) await this.writing.get(threadId);
    if (generation !== this.generation || this.loading(threadId)) throw new Error(SYNC_ERROR);
    return this.selection(threadId);
  }

  selection(threadId: string | null): ModelSelection {
    const selection = this.entries.get(threadId)?.selection ?? this.defaults.get(threadId) ?? EMPTY_SELECTION;
    const models = this.host.getSnapshot().models;
    const resolved = resolveModelSelection(models, selection);
    if (!selection.model && resolved.model) this.defaults.set(threadId, resolved);
    return resolved;
  }

  scopedAccess(threadId: string | null) {
    return threadId ? this.entries.get(threadId)?.access : undefined;
  }

  access(threadId: string | null) {
    const state = this.host.getSnapshot();
    return this.scopedAccess(threadId) ?? state.preferredAccess ?? state.settings.access;
  }

  private show(threadId = this.host.getSnapshot().selected, updateQueue = false) {
    const selection = this.selection(threadId);
    const state = this.host.getSnapshot();
    const access = this.scopedAccess(threadId);
    if (state.selected === threadId) this.host.patch({
      preferredAccess: state.preferredAccess ?? state.settings.access,
      settings: { ...state.settings, ...selection, access: this.access(threadId) },
      modelSettingsLoading: this.loading(threadId) });
    if (threadId && updateQueue) this.host.updateQueue(threadId, { ...selection, ...(access && { access }) });
    for (const listener of this.listeners) listener();
  }

  // A catalog update only changes availability; only an explicit edit may save a new selection.
  catalogChanged() { this.show(); }

  change(patch: Partial<SettingsEdit>, threadId = this.host.getSnapshot().selected) {
    const previous = this.selection(threadId);
    const { access, ...modelPatch } = patch;
    const selection = { ...previous, ...modelPatch };
    if (patch.model && patch.model !== previous.model && patch.effort === undefined) selection.effort = "";
    const models = this.host.getSnapshot().models;
    const normalized = models.length ? resolveModelSelection(models, selection) : selection;
    this.saveSelection({ threadId, previous, selection: normalized, access });
  }

  private saveSelection({ threadId, previous, selection: normalized, access }: {
    threadId: string | null; previous: ModelSelection; selection: ModelSelection; access?: AccessMode;
  }) {
    const models = this.host.getSnapshot().models;
    if (threadId && this.host.getSnapshot().conversations[threadId]?.activeTurn
      && (normalized.model !== previous.model || normalized.effort !== previous.effort)) {
      const pending = this.notifying.get(threadId);
      const label = (model: string) => models.find((entry) => entry.model === model)?.displayName || model;
      this.notifying.set(threadId, { turnId: this.host.getSnapshot().conversations[threadId].activeTurn!,
        fromModel: pending?.fromModel ?? label(previous.model), toModel: label(normalized.model),
        modelChanged: Boolean(pending?.modelChanged) || normalized.model !== previous.model });
    }
    const pendingAccess = access ?? this.dirty.get(threadId)?.access;
    this.entries.set(threadId, { threadId, selection: normalized, access: access ?? this.scopedAccess(threadId),
      revision: this.entries.get(threadId)?.revision ?? 0 });
    this.edits.set(threadId, (this.edits.get(threadId) ?? 0) + 1);
    this.failed.delete(threadId);
    if (this.api) {
      this.dirty.set(threadId, pendingAccess ? { ...normalized, access: pendingAccess } : normalized);
      this.save(threadId);
    }
    this.show(threadId, true);
  }

  /** A newly allocated thread keeps the draft's latest choice, separate from future drafts. */
  created(threadId: string, selection: SettingsEdit = this.selection(null)) { this.change(selection, threadId); }

  select(threadId: string | null): Promise<void> {
    const pending = this.load(threadId);
    this.show(threadId);
    return pending;
  }

  private receive = (snapshot: ModelSettingsSnapshot) => {
    const { threadId } = snapshot;
    if (this.writing.has(threadId) || this.dirty.has(threadId)) {
      if (snapshot.revision > (this.deferred.get(threadId)?.revision ?? -1)) this.deferred.set(threadId, snapshot);
      return;
    }
    if (snapshot.revision < (this.entries.get(threadId)?.revision ?? -1)) return;
    this.entries.set(threadId, snapshot);
    this.failed.delete(threadId);
    // Composer defaults can still be loading. Only saved settings should change a restored queue.
    this.show(threadId, snapshot.selection !== null || snapshot.access !== undefined);
  };

  private load(threadId: string | null): Promise<void> {
    if (!this.api) return Promise.resolve();
    const pending = this.reading.get(threadId);
    if (pending) return pending;
    const generation = this.generation;
    const edit = this.edits.get(threadId);
    const revision = this.entries.get(threadId)?.revision;
    const reading = this.api.read(threadId).then((snapshot) => {
      if (generation === this.generation && edit === this.edits.get(threadId)) this.receive(snapshot);
    }).catch(() => {
      if (generation !== this.generation || edit !== this.edits.get(threadId)
        || revision !== this.entries.get(threadId)?.revision) return;
      this.failed.add(threadId); this.host.report(SYNC_ERROR);
    }).finally(() => {
      if (this.reading.get(threadId) !== reading) return;
      this.reading.delete(threadId); this.show(threadId);
    });
    this.reading.set(threadId, reading);
    this.show(threadId);
    return reading;
  }

  private save(threadId: string | null) {
    if (!this.api || this.writing.has(threadId)) return;
    const api = this.api;
    const generation = this.generation;
    const writing = this.saveChanges(api, threadId).catch(() => {
      if (generation !== this.generation) return;
      this.failed.add(threadId); this.host.report(SYNC_ERROR);
    }).finally(() => {
      if (this.writing.get(threadId) !== writing) return;
      this.writing.delete(threadId);
      if (this.dirty.has(threadId) && !this.failed.has(threadId)) this.save(threadId);
      const deferred = this.deferred.get(threadId);
      this.deferred.delete(threadId);
      if (deferred && !this.failed.has(threadId)) this.receive(deferred);
      this.show(threadId);
    });
    this.writing.set(threadId, writing);
  }

  private async saveChanges(api: ModelSettingsApi, threadId: string | null) {
    while (this.dirty.has(threadId)) {
      const selection = this.dirty.get(threadId)!;
      this.dirty.delete(threadId);
      try {
        const snapshot = await api.write(threadId, selection);
        if (!this.dirty.has(threadId)) {
          this.entries.set(threadId, snapshot);
          if (this.notifying.has(threadId)) {
            this.host.patch(appendModelChange(this.host.getSnapshot(), snapshot, this.notifying.get(threadId)!));
            this.notifying.delete(threadId);
          }
        }
      } catch (error) {
        if (!this.dirty.has(threadId)) this.dirty.set(threadId, selection);
        throw error;
      }
    }
  }

  async refresh() {
    if (!this.api) return;
    const generation = this.generation;
    try { await this.subscribe(); }
    catch { if (generation === this.generation) { this.host.report(SYNC_ERROR); this.show(); } return; }
    if (generation !== this.generation) return;
    const state = this.host.getSnapshot();
    const scopes = new Set([null, state.selected, ...Object.keys(state.queued)]);
    for (const id of scopes) {
      if (this.dirty.has(id)) { this.failed.delete(id); this.save(id); }
    }
    await Promise.all([...scopes].map((id) => this.load(id)));
  }

  private subscribe(): Promise<void> {
    if (!this.api || this.stopSubscription) return Promise.resolve();
    if (this.subscription) return this.subscription;
    const generation = this.generation;
    const subscription = this.api.subscribe((snapshot) => {
      if (generation === this.generation) this.receive(snapshot);
    }).then((unsubscribe) => {
      if (generation !== this.generation) { unsubscribe(); return; }
      this.stopSubscription = unsubscribe;
    }).finally(() => {
      if (this.subscription === subscription) this.subscription = undefined;
    });
    this.subscription = subscription;
    return subscription;
  }

  start(api: ModelSettingsApi) {
    this.api = api;
    const generation = ++this.generation;
    this.show();
    void this.refresh();
    return () => {
      if (generation !== this.generation) return;
      ++this.generation; this.stopSubscription?.(); this.stopSubscription = undefined;
      this.subscription = undefined; this.api = undefined; this.reading.clear();
    };
  }
}
