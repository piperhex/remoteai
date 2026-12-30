import { Channel, invoke } from '@tauri-apps/api/core';
import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { desktopChatConnection } from '../pages/codexGui/remote/desktopChatConnection';
import { ConversationToolClient, type ConversationToolCall } from './conversationToolClient';

export async function startConversationToolBridge() {
  const id = randomUUID();
  const client = new ConversationToolClient((identity, deviceId, events) =>
    desktopChatConnection(identity, deviceId, events, 'tools'),
    (id, ticket) => invoke<boolean>('gui_remote_conversation_dispatch', ticket ? { id, ticket } : { id }));
  const events = new Channel<ConversationToolCall | { cancel: string }>();
  events.onmessage = call => {
    if ('cancel' in call) return client.cancelDesktop(call.cancel);
    void client.request(call)
      .then(value => ({ Ok: value }), (error: unknown) => ({
        Err: error instanceof Error ? error.message : 'REMOTE_CONVERSATION_UNAVAILABLE',
      }))
      .then(reply => invoke('gui_remote_conversation_result', { id: call.id, reply }))
      .catch(() => { /* Rust expires the pending request if the main renderer is gone. */ });
  };
  await invoke('gui_remote_conversation_attach', { id, events });
  return () => {
    client.close();
    void invoke('gui_remote_conversation_attach', { id, events: null }).catch(() => {});
  };
}
