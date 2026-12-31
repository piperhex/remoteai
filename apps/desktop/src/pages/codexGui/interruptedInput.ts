import { guiApi } from '../../../../../shared/conversation/api';
import { interruptedInputs } from '../../../../../shared/conversation/sentMessages';
import { uiText } from '../../../../../shared/localization/uiText';
import type { AccessMode, MessageInput, Thread, Turn } from '../../../../../shared/conversation/types';

/** Only replay a confirmed send if the engine stopped before recording any part of it. */
export async function continuationInputs(threadId: string, turn: Turn | undefined, message: MessageInput) {
  if (!message.continueTurnId) return [message];
  const changed = () => new Error(uiText('client.cliGui.historyFailed'));
  if (turn?.id !== message.continueTurnId || turn.status !== 'interrupted') throw changed();
  const original = interruptedInputs(turn);
  if (!original) return [message];
  const { thread } = await guiApi.request<{ thread: Thread }>({ operation: 'read', threadId,
    window: { pageSize: 1, deferProcesses: true } });
  const latest = thread.turns?.at(-1);
  if (thread.id !== threadId || latest?.id !== turn.id || latest.status !== 'interrupted') throw changed();
  return latest.items.length ? [message] : original;
}

export async function startWithInputs(options: { threadId: string; model?: string; effort?: string;
  access: AccessMode; cwd?: string }, inputs: MessageInput[], batch = false) {
  const planMode = inputs[0]?.planMode;
  const mode = planMode === true || (planMode === false && options.model) ? { planMode } : {};
  const messages = inputs.map(({ text, images, skills, attachments, transferMode }) => ({ text, images, skills,
    ...(attachments?.length && { attachments }), ...(transferMode && { transferMode }) }));
  return guiApi.request<{ turn: Turn }>(batch || messages.length > 1
    ? { ...options, ...mode, operation: 'sendBatch', messages }
    : { ...options, ...mode, operation: 'send', ...messages[0] });
}
