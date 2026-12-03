import { promptSuggestionTarget } from '../../../../shared/chat/nextPromptSuggestion';
import type { PetReplySource, PetReplyTarget } from '../../../../shared/companionPet/reply';
import { completedTurnSuggestion, savedTurnSuggestion } from '../pages/codexGui/completedTurnSuggestion';
import { pendingAsyncQuestions } from '../../../../shared/conversation/asyncQuestionState';
import { getGuiController } from '../pages/codexGui/session';

const accepted = new Map<string, string>();

function available({ threadId, turnId }: PetReplyTarget) {
  const state = getGuiController().getSnapshot();
  const current = state.conversations[threadId];
  const turn = current?.turns.at(-1);
  if (!current || turn?.status !== 'completed' || current.activeTurn || current.error
    || state.connection !== 'ready' || state.workspaceBusy || state.sending || state.goals?.[threadId]
    || state.deleting === threadId || state.compacting === threadId || state.queued[threadId]?.length
    || state.archived && state.selected === threadId || state.approvals.some(event => event.params.threadId === threadId)
    || pendingAsyncQuestions(current).length || accepted.get(threadId) === turn.id) return;
  if (turn.id === turnId || turnId === 'refresh:' + current.thread.updatedAt) return current;
}

async function prepare(target: PetReplyTarget) {
  const controller = getGuiController();
  await controller.loadRemoteThread(target.threadId);
  if (!available(target)) return;
  await controller.modelCatalog.ready();
  const selection = await controller.modelSettings.ready(target.threadId);
  const current = available(target);
  if (!current) return;
  const model = controller.getSnapshot().models.find(entry => entry.model === selection.model);
  const suggestion = promptSuggestionTarget({ id: target.threadId, turns: current.turns }, model);
  if (suggestion) return { suggestion, selection };
}

export const desktopPetReplies: PetReplySource = {
  async readPetReply(target) {
    const prepared = await prepare(target);
    if (!prepared) return null;
    const { suggestion } = await completedTurnSuggestion(prepared.suggestion);
    const turnId = prepared.suggestion.sourceTurnId;
    return suggestion && available({ ...target, turnId }) ? { turnId, text: suggestion } : null;
  },
  async sendPetReply(target, text) {
    const prepared = await prepare(target);
    if (!prepared || prepared.suggestion.sourceTurnId !== target.turnId || !text
      || savedTurnSuggestion(prepared.suggestion) !== text || !available(target)) return false;
    const controller = getGuiController();
    const { threadId } = target;
    const settings = { ...controller.getSnapshot().settings, ...prepared.selection };
    if (!controller.queue.enqueue(threadId, { text, images: [], skills: [] }, settings)) return false;
    accepted.set(threadId, prepared.suggestion.sourceTurnId);
    if (accepted.size > 256) accepted.delete(accepted.keys().next().value!);
    try { await controller.queueJournal.saved(); }
    catch { controller.queue.hold(threadId); return false; }
    void controller.queue.flush(threadId);
    return true;
  },
};
