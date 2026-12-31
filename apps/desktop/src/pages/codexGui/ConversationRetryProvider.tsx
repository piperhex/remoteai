import type { ReactNode } from 'react';
import { TurnRetryProvider } from '../../../../../shared/chat/TurnRetryContext';
import { retryableTurnTarget, sameRetryTarget, type TurnRetryTarget } from '../../../../../shared/chat/turnRetry';
import { guiApi } from '../../../../../shared/conversation/api';
import { CONTINUE_MESSAGE } from '../../../../../shared/conversation/continuation';
import type { GuiController } from './controller';
import type { GuiState } from '../../../../../shared/conversation/types';

export function conversationRetryState(state: GuiState) {
  const current = state.selected ? state.conversations[state.selected] : undefined;
  const target = retryableTurnTarget(state.selected ?? undefined, current?.turns);
  return {
    target,
    disabled: state.connection !== 'ready' || state.sending || state.archived
      || state.modelCatalogLoading || state.modelSettingsLoading || Boolean(state.workspaceBusy || state.deleting)
      || Boolean((current?.activeTurn && current.activeTurn !== target?.turnId) || state.pendingRequest)
      || Boolean(state.selected && (state.compacting === state.selected || state.queued[state.selected]?.length)),
  };
}

export async function retryConversation(
  controller: GuiController, target: TurnRetryTarget, cancel = false,
): Promise<boolean> {
  const current = conversationRetryState(controller.getSnapshot());
  if (current.disabled || !sameRetryTarget(current.target, target)) return false;
  if (cancel && !(target.errorId && target.retryAtMs)) return false;
  if (target.errorId) {
    const { threadId, turnId, errorId } = target;
    try { return await guiApi.request<boolean>({ operation: 'retryStream', threadId, turnId, errorId,
      ...(cancel && { cancel }) }); }
    catch (error) { controller.report(error); return false; }
  }
  if (target.retryAtMs !== undefined) {
    try { return await guiApi.request<boolean>({ ...target, operation: 'retryCapacity', retryAtMs: target.retryAtMs }); }
    catch (error) { controller.report(error); return false; }
  }
  controller.capacityRetry.cancel(target.threadId);
  return controller.send(CONTINUE_MESSAGE, []);
}

export function ConversationRetryProvider({ controller, state, children }: {
  controller: GuiController; state: GuiState; children: ReactNode;
}) {
  return <TurnRetryProvider {...conversationRetryState(state)}
    onRetry={(target, cancel) => retryConversation(controller, target, cancel)}>
    {children}
  </TurnRetryProvider>;
}
