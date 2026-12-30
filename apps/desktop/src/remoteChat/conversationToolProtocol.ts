import { CHAT_PROTOCOL_VERSION } from '../../../../shared/remote-chat/handshake';

export const GUI_CONVERSATION_TOOL_OPERATION = 'guiConversationTool';
export const REMOTE_CUA_OPERATION = 'remoteCuaTool';
export const REMOTE_CUA_TOOL = 'remote_cua';

export function isConversationToolsHandshake(body: unknown): boolean {
  return typeof body === 'object' && body !== null
    && 'protocolVersion' in body && body.protocolVersion === CHAT_PROTOCOL_VERSION
    && 'conversationToolsOnly' in body && body.conversationToolsOnly === true;
}

/** A target rejection and a lost transport response have different retry semantics for sends. */
export type ConversationToolReply = { ok: true; value: unknown } | { ok: false; error: string };
