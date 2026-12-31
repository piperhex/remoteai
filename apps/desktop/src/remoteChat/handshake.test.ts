// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { ChatOperations } from './operations';
import { guiApi } from '../../../../shared/conversation/api';
import { chatApprovals, chatHandshake } from '../../../../shared/remote-chat/handshake';
import { CONNECTION_ERRORS } from '../../../../shared/remote-chat/connectionErrors';
import { ChatRpc } from '../../../../shared/remote-chat/rpc';
import { REQUEST_TIMEOUT_MS } from '../../../../shared/remote-chat/protocol';

vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { connect: vi.fn(), request: vi.fn(), respond: vi.fn() } }));
afterEach(() => { vi.resetAllMocks(); vi.useRealTimers(); });

it('reuses the desktop session and preserves pending approvals when a phone connects', async () => {
  const approvals = [{ method: 'approval', params: {}, id: 1 }];
  vi.mocked(guiApi.connect).mockResolvedValue(approvals);
  const result = await new ChatOperations().execute({ kind: 'request', id: 'connect', method: 'connect',
    body: chatHandshake });
  expect(result.error).toBeUndefined();
  expect(chatApprovals(result.data)).toEqual(approvals);
  expect(guiApi.connect).toHaveBeenCalledExactlyOnceWith({ reuseExisting: true });
  expect(result.data).toEqual({ ...chatHandshake, fileBulkV1: true, filePreviewsV1: true,
    htmlFileStreamsV1: true, portStreamsV1: true, portManagerV1: true, androidDisplayV1: true, guiToolWatchV1: true,
    conversationViewsV1: true, taskRecoveryV1: true, planModeV1: true,
    sideChatV1: true, sideChatInputsV1: true, sideChatAccessV1: true,
    runningAgentsV1: true, conversationToolsV1: true, phoneChatsV1: true, agentCommandsV1: true,
    agentProjectsV1: true, codexProjectsV1: true, geminiProjectsV1: true, approvals });
});

it('keeps the original approvals response for clients without directory or phone capabilities', async () => {
  const approvals = [{ method: 'approval', params: {}, id: 2 }];
  vi.mocked(guiApi.connect).mockResolvedValue(approvals);
  const result = await new ChatOperations().execute({ kind: 'request', id: 'legacy', method: 'connect',
    body: { protocolVersion: chatHandshake.protocolVersion } });
  expect(result.error).toBeUndefined();
  expect(chatApprovals(result.data)).toEqual(approvals);
});

it.each([undefined, { protocolVersion: 2 }, { protocolVersion: '1' }, null, {}])(
  'rejects incompatible or malformed handshakes before starting Codex: %j', async (body) => {
    const result = await new ChatOperations().execute({ kind: 'request', id: 'connect', method: 'connect', body });
    expect(result.error).toBe(CONNECTION_ERRORS.incompatible);
    expect(guiApi.connect).not.toHaveBeenCalled();
  },
);

it('negotiates conversation tools without starting the interactive GUI or exposing pending approvals', async () => {
  const result = await new ChatOperations().execute({ kind: 'request', id: 'tool-connect', method: 'connect',
    body: { protocolVersion: chatHandshake.protocolVersion, conversationToolsOnly: true } });
  expect(result.data).toEqual({ protocolVersion: chatHandshake.protocolVersion, conversationToolsV1: true,
    conversationAccessV1: true, conversationAppendAccessV1: true,
    agentProjectsV1: true, guiToolWatchV1: true, remoteCuaV1: true });
  expect(guiApi.connect).not.toHaveBeenCalled();
});

it('rejects PC replies with missing or incompatible protocol versions or invalid approvals', () => {
  expect(() => chatApprovals({ protocolVersion: 2, approvals: [] })).toThrow(CONNECTION_ERRORS.incompatible);
  expect(() => chatApprovals({ ...chatHandshake, approvals: null })).toThrow(CONNECTION_ERRORS.invalid);
  expect(() => chatApprovals([])).toThrow(CONNECTION_ERRORS.incompatible);
});

it.each([
  ['请先下载 Codex，即可开始对话。', CONNECTION_ERRORS.missingGui],
  ['Codex 暂时无法启动，请检查 Codex 配置后重试。', CONNECTION_ERRORS.startup],
  ['Codex 响应超时，请检查连接状态。', CONNECTION_ERRORS.guiTimeout],
  ['Codex 已断开连接，请重新连接后继续。', CONNECTION_ERRORS.guiDisconnected],
  ['暂时无法准备对话，请稍后重试。', CONNECTION_ERRORS.workspace],
  [new Error('spawn C:/private/user/codex.exe token=secret'), CONNECTION_ERRORS.gui],
])('explains GUI failures without exposing internal details', async (failure, message) => {
  vi.mocked(guiApi.connect).mockRejectedValue(failure);
  const result = await new ChatOperations().execute({ kind: 'request', id: 'connect', method: 'connect',
    body: chatHandshake });
  expect(result.error).toBe(message);
});

it('gives initialization timeouts a connection-specific recovery action', async () => {
  vi.useFakeTimers();
  const rpc = new ChatRpc({ prefix: 'test', send: async () => {}, event: () => {} });
  const result = expect(rpc.request('connect', chatHandshake)).rejects.toThrow(CONNECTION_ERRORS.guiTimeout);
  await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS);
  await result;
  rpc.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('negotiates directory mode per connection and omits accumulated sidebar data from pages and receipts', async () => {
  const host = new ChatOperations();
  vi.mocked(guiApi.connect).mockResolvedValue([]);
  vi.mocked(guiApi.request).mockResolvedValue({ data: [
    { id: 'directory-test', preview: '', cwd: '/fixture', updatedAt: 1 },
  ], nextCursor: null });
  await host.execute({ kind: 'request', id: 'new-connect', method: 'connect', body: chatHandshake }, 'relay', 'new');
  const basic = await host.execute({ kind: 'request', id: 'old-connect', method: 'connect',
    body: { protocolVersion: 1 } }, 'relay', 'old');
  expect(basic.data).toMatchObject({ protocolVersion: 1, approvals: [] });
  expect(host.directorySessions.has('new')).toBe(true);
  expect(host.directorySessions.has('old')).toBe(false);
  const index = await host.execute({ kind: 'request', id: 'index', method: 'request',
    body: { operation: 'projectThreadIndex', archived: false } }, 'relay', 'new');
  expect(index.error).toBeTruthy();
  expect(guiApi.request).not.toHaveBeenCalled();
  const page = await host.execute({ kind: 'request', id: 'new-list', method: 'request',
    body: { operation: 'list', archived: false } }, 'relay', 'new');
  expect(page.error).toBeUndefined();
  expect(page.data).not.toHaveProperty('sidebar');
  const read = await host.execute({ kind: 'request', id: 'new-read', method: 'request',
    body: { operation: 'threadRead', threadId: 'directory-test', turnId: 'turn' } }, 'relay', 'new');
  expect(read.data).toEqual({ ok: true });
  const legacy = await host.execute({ kind: 'request', id: 'old-list', method: 'request',
    body: { operation: 'list', archived: false } }, 'relay', 'old');
  expect(legacy.data).toHaveProperty('sidebar.threads');
  host.release();
});
