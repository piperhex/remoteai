import { expect, it, vi } from 'vitest';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import type { ConversationToolCall } from './conversationToolClient';
import { startConversationToolBridge } from './conversationToolBridge';

const native = vi.hoisted(() => ({
  invoke: vi.fn(), dial: vi.fn(), stop: vi.fn(),
}));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: native.invoke,
  Channel: class { onmessage?: (call: ConversationToolCall) => void; },
}));
vi.mock('../pages/codexGui/remote/desktopChatConnection', () => ({ desktopChatConnection: native.dial }));

it('attaches a main-renderer channel, claims before sending, then reports the target receipt to Rust', async () => {
  const receipt = { threadId: 'remote', turnId: 'turn', status: 'sent' };
  native.invoke.mockResolvedValue(true);
  const request = vi.fn(async (method: string) =>
    method === 'connect' ? { conversationToolsV1: true } : { ok: true, value: receipt });
  native.dial.mockImplementation((_identity, _device, events: ConnectionEvents) => ({
    start: events.ready, stop: native.stop, request,
  }));
  const close = await startConversationToolBridge();
  const [, { id: renderer, events }] = native.invoke.mock.calls[0];
  expect(native.invoke).toHaveBeenCalledWith('gui_remote_conversation_attach', { id: renderer, events });
  const identity = { baseUrl: 'https://test.invalid', userId: 'owner' };
  events.onmessage({ id: 'call', deviceId: 'remote', identity, expiresAt: Date.now() + 1_000,
    params: { name: 'gui_create_conversation', arguments: { requestId: 'mutation' } } });
  await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledWith('gui_remote_conversation_result', {
    id: 'call', reply: { Ok: receipt },
  }));
  expect(native.dial).toHaveBeenCalledWith(identity, 'remote', expect.anything(), 'tools');
  expect(native.invoke.mock.calls[1]).toEqual(['gui_remote_conversation_dispatch', { id: 'call' }]);
  expect(native.invoke.mock.invocationCallOrder[1]).toBeLessThan(request.mock.invocationCallOrder[1]);
  expect(native.stop).toHaveBeenCalledOnce();
  close();
  expect(native.invoke).toHaveBeenLastCalledWith('gui_remote_conversation_attach', { id: renderer, events: null });
});
