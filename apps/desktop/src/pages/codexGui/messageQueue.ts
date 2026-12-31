import { randomUUID } from '../../../../../shared/crypto/randomUUID';
import { uiText } from "../../../../../shared/localization/uiText";
import { guiApi } from "../../../../../shared/conversation/api";
import { resumedConversationSnapshot as conversation } from './conversationSnapshot';
import { withSentMessage } from "../../../../../shared/conversation/sentMessages";
import { queueSendError } from "./queueSendError";
import { continuationInputs, startWithInputs } from './interruptedInput';
import { modelSelectionError } from "../../../../../shared/conversation/modelSelection";
import type { GuiState, MessageInput, QueuedMessage, Settings, Thread, Turn } from "../../../../../shared/conversation/types";

const MAX_QUEUED_MESSAGES = 100;
const MAX_RECORDED_CANCELLATIONS = 1000;
interface QueueHost {
  saved: () => Promise<void>;
  active: () => boolean;
  getSnapshot: () => GuiState;
  patch: (patch: Partial<GuiState>) => void;
  report: (error: unknown) => void;
  acceptTurn: (threadId: string, turn: Turn) => void;
  catalogGuard?: () => () => boolean;
  selection?: (threadId: string) => Pick<Settings, "model" | "effort">;
  generateTitle?: (thread: Thread, prompt: string) => Promise<void>;
}

function withMessages(queued: GuiState['queued'], threadId: string, messages: QueuedMessage[]) {
  if (messages.length) return { ...queued, [threadId]: messages };
  const next = { ...queued };
  delete next[threadId];
  return next;
}

export class MessageQueue {
  private pending = new Set<string>();
  private cancelledIds: string[] = [];
  constructor(private host: QueueHost) {}
  /** Bounded receipts survive snapshot coalescing, without retaining message contents. */
  cancelledMessages = (): readonly string[] => this.cancelledIds;
  private list = (threadId: string) => this.host.getSnapshot().queued[threadId] ?? [];
  private update = (threadId: string, messages: QueuedMessage[]) => {
    this.host.patch({ queued: withMessages(this.host.getSnapshot().queued, threadId, messages) });
  };
  enqueue = (threadId: string, input: MessageInput,
    settings: Pick<Settings, "model" | "effort" | "access"> = this.host.getSnapshot().settings): boolean => {
    if (this.list(threadId).length >= MAX_QUEUED_MESSAGES) {
      this.host.report(uiText("client.conversation.theMessageQueueIsFullWaitForMessagesToSend"));
      return false;
    }
    this.update(threadId, [...this.list(threadId), { ...input, id: randomUUID(),
      model: settings.model, effort: settings.effort, access: settings.access }]);
    return true;
  };
  remove = (threadId: string, id: string) => {
    const item = this.list(threadId).find(message => message.id === id);
    if (item && !item.busy && !item.needsReview) {
      this.cancelledIds = [...this.cancelledIds, id].slice(-MAX_RECORDED_CANCELLATIONS);
    }
    this.update(threadId, this.list(threadId).filter((item) => item.id !== id || item.busy));
    void this.flush(threadId);
  };
  hold = (threadId: string) => {
    this.update(threadId, this.list(threadId).map(item => item.busy ? item : { ...item,
      needsReview: true, error: uiText("client.conversation.couldNotConfirmWhetherTheMessageWasSavedCheckThe") }));
  };
  move = (threadId: string, id: string, direction: "up" | "down") => {
    const messages = this.list(threadId);
    const index = messages.findIndex((item) => item.id === id);
    const targetIndex = index + (direction === "up" ? -1 : 1);
    const item = messages[index];
    const neighbor = messages[targetIndex];
    if (!item || !neighbor || item.busy || neighbor.busy) return;
    const reordered = [...messages];
    [reordered[index], reordered[targetIndex]] = [neighbor, item];
    this.update(threadId, reordered);
  };
  updateSettings = (threadId: string, settings: Partial<Pick<Settings, "model" | "effort" | "access">>) => {
    const messages = this.list(threadId);
    // Refreshing unchanged settings must not turn a queue read into a durable write.
    const updated = messages.map(item => {
      if (item.busy) return item;
      const { model = item.model, effort = item.effort, access = item.access } = settings;
      if (model === item.model && effort === item.effort && access === item.access) return item;
      return { ...item, model, effort, access };
    });
    if (updated.some((item, index) => item !== messages[index])) this.update(threadId, updated);
  };
  take = (threadId: string, id: string): MessageInput | undefined => {
    const item = this.list(threadId).find((message) => message.id === id);
    if (!item || item.busy) return;
    this.remove(threadId, id);
    return { text: item.text, images: item.images, skills: item.skills, attachments: item.attachments,
      ...(item.planMode && { planMode: true }) };
  };
  private claim = (threadId: string, ids: Set<string>) => {
    const messages = this.list(threadId).map((item) => ids.has(item.id)
      ? { ...item, busy: true, error: undefined } : item);
    this.update(threadId, messages);
    return messages.filter(item => ids.has(item.id));
  };
  // Reconciliation replaces contested objects, invalidating only this window's pending dispatch.
  private owns = (threadId: string, messages: QueuedMessage[]) =>
    messages.every(message => this.list(threadId).includes(message));
  private release = (threadId: string, messages: QueuedMessage[]) => {
    if (!this.list(threadId).some(item => messages.includes(item))) return;
    this.update(threadId, this.list(threadId).map(item => messages.includes(item) ? { ...item, busy: false } : item));
  };
  private fail = (threadId: string, messages: QueuedMessage[], error: unknown, dispatched = true) => {
    this.host.report(error);
    this.update(threadId, this.list(threadId).map((item) => messages.includes(item)
      ? { ...item, busy: false, needsReview: dispatched,
        error: queueSendError(error, dispatched) } : item));
  };
  private completeSend = (threadId: string, turnId: string, messages: QueuedMessage[], userMessageIndex: number) => {
    const state = this.host.getSnapshot();
    const current = state.conversations[threadId];
    if (!current) return;
    const ids = new Set(messages.map((item) => item.id));
    const remaining = this.list(threadId).filter(item => !ids.has(item.id));
    this.host.patch({
      queued: withMessages(state.queued, threadId, remaining),
      conversations: { ...state.conversations, [threadId]: { ...current,
        turns: current.turns.map((turn) => turn.id === turnId
          ? withSentMessage(turn, messages, userMessageIndex) : turn) } },
    });
  };
  private resume = async (threadId: string, message: QueuedMessage): Promise<boolean> => {
    const cwd = this.host.getSnapshot().projectOverrides[threadId];
    const { thread } = await guiApi.request<{ thread: Thread }>({
      operation: "resume", threadId, access: message.access, cwd });
    const state = this.host.getSnapshot();
    if (!this.host.active() || state.connection !== "ready" || state.conversations[threadId]?.activeTurn) return false;
    const current = conversation(thread, state.conversations[threadId]);
    this.host.patch({ conversations: { ...state.conversations, [threadId]: current } });
    return !current.activeTurn;
  };
  flush = async (threadId: string, retry = false): Promise<void> => {
    const state = this.host.getSnapshot();
    // A single turn has just one collaboration mode. Never combine a plan
    // request with subsequent instructions to implement it.
    const pending = this.list(threadId);
    const split = pending.findIndex(item => Boolean(item.planMode) !== Boolean(pending[0].planMode));
    const messages = split < 0 ? pending : pending.slice(0, split);
    if (!this.host.active() || state.modelCatalogLoading || state.workspaceBusy
      || state.connection !== "ready" || state.sending
      || state.compacting === threadId
      || this.pending.has(threadId)
      || state.conversations[threadId]?.activeTurn || !messages.length
      || messages.some(item => item.busy)
      || modelSelectionError(state.models, messages[0])
      || (!retry && messages.some(item => item.needsReview))) return;
    this.pending.add(threadId);
    const ids = new Set(messages.map((item) => item.id));
    const claimed = this.claim(threadId, ids);
    const currentCatalog = this.host.catalogGuard?.() ?? (() => true);
    let sent = false;
    let dispatched = false;
    try {
      await this.host.saved();
      if (!this.owns(threadId, claimed)) return;
      if (!await this.resume(threadId, messages[0]) || !currentCatalog()) return;
      if (!this.owns(threadId, claimed)) return;
      const thread = this.host.getSnapshot().conversations[threadId]?.thread;
      const latest = this.host.getSnapshot().conversations[threadId]?.turns.at(-1);
      // Two viewers can resume the same stopped turn before either receives the new lifecycle.
      const continuation = messages.find(message => message.continueTurnId);
      const batch = messages.filter(message => !message.continueTurnId || message === continuation
        || message.continueTurnId !== continuation?.continueTurnId);
      const inputs = (await Promise.all(batch.map(message => continuationInputs(threadId, latest, message)))).flat();
      if (!this.owns(threadId, claimed) || !currentCatalog()) return;
      if (continuation && this.host.getSnapshot().conversations[threadId]?.activeTurn) return;
      dispatched = true;
      const { turn } = await startWithInputs({ threadId, cwd: this.host.getSnapshot().projectOverrides[threadId],
        model: messages[0].model || undefined, effort: messages[0].effort || undefined, access: messages[0].access },
      inputs, true);
      this.host.acceptTurn(threadId, withSentMessage(turn, inputs.map(input => ({ ...input, id: messages[0].id })), 0));
      this.completeSend(threadId, turn.id, messages, 0);
      if (thread) void this.host.generateTitle?.(thread, inputs.map(message => message.text).join('\n'));
      sent = true;
    } catch (error) { this.fail(threadId, claimed, error, dispatched); }
    finally {
      this.pending.delete(threadId); this.release(threadId, claimed);
      if (!currentCatalog()) {
        const selection = this.host.selection?.(threadId);
        if (selection) this.updateSettings(threadId, selection);
        void this.flush(threadId);
      }
    }
    if (sent) void this.flush(threadId);
  };
  steer = async (threadId: string, id: string) => {
    const state = this.host.getSnapshot();
    const turnId = state.conversations[threadId]?.activeTurn;
    const item = this.list(threadId).find((entry) => entry.id === id);
    if (item?.planMode) {
      this.host.report(uiText("client.shared.waitForTheCurrentTaskToFinish"));
      return;
    }
    if (!this.host.active() || state.connection !== "ready" || !turnId || !item || item.busy || item.continueTurnId
      || state.modelCatalogLoading || modelSelectionError(state.models, item)
      || this.pending.has(threadId)) return;
    this.pending.add(threadId);
    const ids = new Set([id]);
    const userMessageIndex = state.conversations[threadId].turns.find((turn) => turn.id === turnId)
      ?.items.filter((entry) => entry.type === "userMessage").length ?? 0;
    const claimed = this.claim(threadId, ids);
    let dispatched = false;
    try {
      await this.host.saved();
      if (!this.owns(threadId, claimed)) return;
      dispatched = true;
      await guiApi.request({ operation: "steer", threadId, turnId,
        ...(item.transferMode ? { transferMode: item.transferMode } : {}),
        text: item.text, images: item.images, skills: item.skills,
        ...(item.attachments?.length ? { attachments: item.attachments } : {}) });
      this.completeSend(threadId, turnId, [item], userMessageIndex);
    } catch (error) { this.fail(threadId, claimed, error, dispatched); }
    finally { this.pending.delete(threadId); this.release(threadId, claimed); }
    void this.flush(threadId);
  };
}
