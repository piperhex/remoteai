import type { PaseoAgentHandle } from '@getpaseo/client';
import type { CliRequest } from '../../../shared/cli-gui/types';
import { HISTORY_ENTRY_LIMIT } from '../../../shared/chat/historyBudget';
import { HISTORY_PAGE_SIZE, olderTimelinePage, type CliImageHistory } from './imageHistory';
import { MAX_ATTACHMENTS } from '../../../shared/conversation/attachmentTypes';
import { projectPrompt } from './project';
import { cliImages } from './images';
import type { SessionClient } from './sessionClient';

// Only the host resolves a conversation mention. The public request has no snapshot field.
export type PreparedMessage = Extract<CliRequest, { action: 'send' | 'editMessage' }> & {
  referenceContext?: string; phoneContext?: string;
};

export function validateMessage(agent: PaseoAgentHandle, request: PreparedMessage) {
  if (agent.current()?.labels.remoteaiPhoneId !== request.phone?.deviceId
    || (request.phone ? !request.phoneContext : request.phoneContext !== undefined)) {
    throw new Error('client.cliGui.invalidRequest');
  }
  const images = cliImages(request.images);
  if (request.context && (typeof request.context !== 'string' || request.context.length > 128_000)) {
    throw new Error('client.cliGui.invalidRequest');
  }
  const attachments = request.attachments ?? [];
  if (!Array.isArray(attachments) || attachments.length > MAX_ATTACHMENTS || attachments.some(item =>
    !item || typeof item.name !== 'string' || !item.name.trim() || typeof item.path !== 'string'
    || /[\x00-\x1f\x7f]/u.test(item.path) || (item.kind === 'conversation'
      ? !/^codex-thread:\/\/[^/\\]{1,200}$/u.test(item.path) || item.data !== undefined
      : !item.path))) throw new Error('client.cliGui.invalidRequest');
  const files = attachments.filter(item => item.kind !== 'conversation');
  if (files.length !== attachments.length) {
    if (typeof request.referenceContext !== 'string' || !request.referenceContext.trim()
      || request.referenceContext.length > 400_000) throw new Error('client.cliGui.historyFailed');
  } else if (request.referenceContext !== undefined) throw new Error('client.cliGui.invalidRequest');
  if (typeof request.text !== 'string' || (!request.text.trim() && !images.length && !attachments.length)
    || request.text.length > 1_000_000 || typeof request.messageId !== 'string'
    || !request.messageId.trim() || request.messageId.length > 200) throw new Error('client.cliGui.invalidRequest');
  if (agent.archivedAt || agent.pendingPermissions?.length) throw new Error('client.cliGui.busy');
  const message = projectPrompt(agent.current()?.labels.remoteaiProject, request.text, files);
  return { images, message, attachments };
}

/** The user can expand the live window across several pages of tool calls. */
async function lastUserMessage(agent: PaseoAgentHandle) {
  let page = await agent.timeline.refetch({ limit: HISTORY_PAGE_SIZE, projection: 'projected' });
  if (page.error || !page.agent) throw new Error('client.cliGui.historyFailed');
  let remaining = HISTORY_ENTRY_LIMIT;
  while (remaining > 0) {
    for (let index = page.entries.length - 1; index >= 0; index--) {
      const { item } = page.entries[index];
      if (item.type === 'user_message') return item;
    }
    remaining -= page.entries.length;
    if (!page.hasOlder || remaining <= 0 || !page.entries.length) return;
    page = await olderTimelinePage(agent, page);
  }
}

/** Check the latest provider ID under the same per-agent lock used for send, queue and engine changes.
 * A stale phone or a second desktop must never rewind past a newer turn. */
export async function prepareRewind(agent: PaseoAgentHandle, controls: SessionClient['controls'],
  request: Extract<PreparedMessage, { action: 'editMessage' }>, history: CliImageHistory) {
  const { targetMessageId, messageId, id } = request;
  if (request.engine !== 'claude' || !controls || !request.text.trim() || !targetMessageId
    || targetMessageId === messageId || !agent.current()?.capabilities?.supportsRewindConversation) {
    throw new Error('client.cliGui.invalidRequest');
  }
  const original = await lastUserMessage(agent);
  if (original?.messageId !== targetMessageId) throw new Error('client.cliGui.busy');
  return async (ordinal?: number) => {
    // A live Claude query can retain the cancelled prompt even after the visible timeline is rewound.
    if (agent.status !== 'running' && !agent.activeTurn) return controls.rewindConversation(id, targetMessageId);
    const position = ordinal ?? await history.nextOrdinal(agent) - 1;
    const reopened = await agent.reload();
    // Replay substitutes a provider ID. Match both position and content, including repeated identical prompts.
    const restored = await lastUserMessage(agent);
    if (!reopened || reopened.agent.status === 'running' || agent.pendingPermissions?.length
      || !restored?.messageId || restored.text !== original.text || await history.nextOrdinal(agent) - 1 !== position) {
      throw new Error('client.cliGui.busy');
    }
    await controls.rewindConversation(id, restored.messageId);
  };
}
