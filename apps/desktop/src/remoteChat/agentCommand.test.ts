// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke as nativeInvoke, type Channel } from '@tauri-apps/api/core';
import { guiApi } from '../../../../shared/conversation/api';
import { ChatConnection } from '../../../../shared/remote-chat/client/connection';
import { chatHandshake } from '../../../../shared/remote-chat/handshake';
import { AGENT_DISCARD, AGENT_RESULT, AGENT_STAGE, type RpcRequest } from '../../../../shared/remote-chat/protocol';
import { ChatRpc } from '../../../../shared/remote-chat/rpc';
import { uiText } from '../../../../shared/localization/uiText';
import { invoke } from '../api/backend';
import { AgentCommandConnection } from '../pages/codexGui/remote/agentCommandConnection';
import { sendRemoteMessage } from './sendMessage';
import { ChatOperations } from './operations';
import { AGENT_UNCONFIRMED, isAgentCommand, stageBody, stagedRequest } from './agentCommandProtocol';

vi.mock('../../../../shared/conversation/api', () => ({
  guiApi: { connect: vi.fn(async () => []), request: vi.fn(), respond: vi.fn() },
}));
vi.mock('../api/backend', async importOriginal => ({ ...await importOriginal<object>(), invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', async importOriginal => ({
  ...await importOriginal<object>(), invoke: vi.fn(), Channel: class { onmessage = () => {}; },
}));
vi.mock('../pages/codexGui/composerBridge', () => ({
  guiComposer: { validateSend: async () => ({ model: 'target-model', effort: 'high' }) },
}));
vi.mock('./sendMessage', () => ({ sendRemoteMessage: vi.fn(async () => ({})) }));

const identity = { baseUrl: 'https://cloud.example', userId: 'owner' };
const deviceId = 'df73d734-9cda-43ba-9e27-9d496af3fd05';
const ticket = '6d561ed7-d12c-4690-8ba7-48af92df961a';
const delivery = vi.fn();
const send = { operation: 'send', threadId: 'remote-thread', text: 'check the files', cwd: '/remote' };
const command = { kind: 'request', id: 'stage', method: 'request', body: stageBody('request', send) } as const;
const read = { ...command, id: 'read', body: { operation: AGENT_RESULT, ticket } };
let host: ChatOperations;
let dispatch: Channel<string>;
let client: AgentCommandConnection;
let frames: RpcRequest[];
let connectionMode: 'direct' | 'relay';

beforeEach(() => {
  connectionMode = 'direct';
  frames = [];
  host = new ChatOperations();
  client = new AgentCommandConnection({ deviceId, delivery, ready: vi.fn(), event: vi.fn(), mode: vi.fn(),
    error: vi.fn(), authorize: vi.fn(), randomBytes: vi.fn(), createPeer: vi.fn() }, identity);
  vi.mocked(nativeInvoke).mockImplementation(async (method, args) => {
    if (method === 'agent_hub_stage_command') {
      dispatch = (args as { dispatch: Channel<string> }).dispatch;
      return ticket;
    }
    if (method === 'agent_hub_discard_command') return;
    throw new Error('unexpected native call');
  });
  vi.mocked(invoke).mockImplementation(async (method, args) => {
    if (method !== 'agent_hub_run_command') throw new Error('unexpected local call');
    expect(args).toEqual({ request: { identity, deviceId, ticket } });
    dispatch.onmessage(ticket);
  });
  vi.spyOn(ChatConnection.prototype, 'request').mockImplementation(async <T>(method: RpcRequest['method'],
    body?: unknown) => {
    const frame: RpcRequest = { kind: 'request', method, id: String(frames.length), body };
    frames.push(frame);
    const response = await host.execute(frame, connectionMode, 'session');
    if (response.error) throw new Error(response.error);
    return response.data as T;
  });
});
afterEach(() => {
  host.release();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.useRealTimers();
});

it('sends only a ticket to Remote Command and accepts the remote host model and delivery receipt', async () => {
  await client.request('connect', chatHandshake);
  await expect(client.request('request', send)).resolves.toEqual({});
  expect(invoke).toHaveBeenCalledWith('agent_hub_run_command', { request: { identity, deviceId, ticket } });
  expect(sendRemoteMessage).toHaveBeenCalledExactlyOnceWith({
    ...send, model: 'target-model', effort: 'high', transferMode: 'direct',
  });
  expect(frames.map(frame => (frame.body as { operation?: string }).operation))
    .toEqual([undefined, AGENT_STAGE, AGENT_RESULT]);
  expect(delivery.mock.calls.map(([item]) => item.phase)).toEqual(['sending', 'sent', 'received']);
});

it.each(['direct', 'relay'] as const)('dispatches Claude commands once over %s even after retries', async mode => {
  connectionMode = mode;
  await client.request('connect', chatHandshake);
  const target = { engine: 'claude', id: 'claude-session', revision: 2 };
  const commands = [
    { ...target, action: 'setMode', mode: 'acceptEdits' },
    { ...target, action: 'editMessage', targetMessageId: 'old', messageId: 'new', text: 'Revised' },
  ];
  const results = [{ currentMode: 'acceptEdits' }, { ok: true }];
  const received: unknown[] = [];
  vi.mocked(invoke).mockImplementation(async (method, args) => {
    if (method === 'cli_gui_request') {
      received.push(args);
      return results[received.length - 1];
    }
    expect(method).toBe('agent_hub_run_command');
    expect(args).toEqual({ request: { identity, deviceId, ticket } });
    dispatch.onmessage(ticket);
    dispatch.onmessage(ticket);
  });
  for (const [index, request] of commands.entries()) {
    const body = { operation: 'cliGui', request };
    expect(await client.request('request', body)).toEqual(results[index]);
    const [stage, reply] = frames.slice(-2);
    expect(stagedRequest(stage).body).toEqual(body);
    expect((await host.execute(stage, mode, 'session')).data).toEqual({ ticket });
    expect((await host.execute(reply, mode, 'session')).data).toEqual(results[index]);
    expect((await host.execute(reply, mode, 'stranger')).error).toBe(AGENT_UNCONFIRMED);
  }
  expect(received).toEqual(commands.map(request => ({ request })));
  expect(sendRemoteMessage).not.toHaveBeenCalled();
});

it('keeps edited file history, saved reviews and deferred details on the target, separate from approval', async () => {
  await client.request('connect', chatHandshake);
  const diff = '--- a/target.txt\n+++ b/target.txt\n@@ -1 +1 @@\n-old\n+remote';
  const turn = { id: 'turn', status: 'completed', items: [], diff };
  const thread = { id: 'remote-thread', preview: '', updatedAt: 1, cwd: '/remote', turns: [turn] };
  vi.mocked(guiApi.request).mockResolvedValueOnce({ thread }).mockResolvedValueOnce({ diff })
    .mockResolvedValueOnce({ items: [{ type: 'fileChange', diff }] });
  const request = { threadId: thread.id, turnId: turn.id };
  expect(await client.request('request', { ...request, operation: 'read' })).toMatchObject({ thread });
  expect(await client.request('request', { ...request, operation: 'savedTurnReview' })).toEqual({ diff });
  expect(await client.request('request', { ...request, operation: 'toolDetails' }))
    .toMatchObject({ items: [{ type: 'fileChange', diff }] });
  expect(invoke).not.toHaveBeenCalledWith('agent_hub_run_command', expect.anything());
  await client.request('respond', { id: 5, decision: 'accept' });
  expect(guiApi.respond).toHaveBeenCalledExactlyOnceWith({ id: 5, decision: 'accept' });
  expect(invoke).toHaveBeenCalledWith('agent_hub_run_command', expect.anything());
});

it('accepts a read before native dispatch, scopes it to one session and deduplicates retries', async () => {
  expect((await host.execute(command, 'direct', 'missing')).error).toBe(AGENT_UNCONFIRMED);
  await client.request('connect', chatHandshake);
  const stage = () => host.execute(command, 'direct', 'session');
  expect((await stage()).data).toEqual({ ticket });
  expect((await stage()).data).toEqual({ ticket });
  expect((await host.execute(read, 'direct', 'stranger')).error).toBe(AGENT_UNCONFIRMED);
  const reply = host.execute(read, 'direct', 'session');
  await client.request('connect', chatHandshake);
  dispatch.onmessage('bogus');
  expect(sendRemoteMessage).not.toHaveBeenCalled();
  dispatch.onmessage(ticket);
  dispatch.onmessage(ticket);
  expect(await reply).toMatchObject({ data: {} });
  expect(await host.execute(read, 'direct', 'session')).toEqual(await reply);
  expect(sendRemoteMessage).toHaveBeenCalledTimes(1);
});

it.each(['disconnect', 'timeout', 'discard'])('invalidates unused tickets on %s', async reason => {
  vi.useFakeTimers();
  await client.request('connect', chatHandshake);
  await host.execute(command, 'direct', 'session');
  const reply = host.execute(read, 'direct', 'session');
  if (reason === 'timeout') await vi.advanceTimersByTimeAsync(30_001);
  else if (reason === 'disconnect') host.release('session');
  else await client.request('request', { operation: AGENT_DISCARD, ticket });
  dispatch.onmessage(ticket);
  expect(sendRemoteMessage).not.toHaveBeenCalled();
  expect(await reply).toMatchObject({ error: AGENT_UNCONFIRMED });
  expect(nativeInvoke).toHaveBeenCalledWith('agent_hub_discard_command', { ticket });
});

it('never retries after loss of a Remote Command receipt, even when the action was already accepted', async () => {
  await client.request('connect', chatHandshake);
  vi.mocked(invoke).mockImplementationOnce(async () => { dispatch.onmessage(ticket); throw new Error('lost'); });
  await expect(client.request('request', send)).rejects.toThrow(uiText(AGENT_UNCONFIRMED));
  expect(sendRemoteMessage).toHaveBeenCalledTimes(1);
  expect(frames.at(-1)?.body).toEqual({ operation: AGENT_DISCARD, ticket });
  expect(delivery.mock.calls.at(-1)?.[0].phase).toEqual('unknown');
});

it('does not fall back to a plain chat mutation for older peers or a disabled setting', async () => {
  vi.mocked(ChatConnection.prototype.request).mockResolvedValueOnce({ ...chatHandshake, approvals: [] });
  await client.request('connect', chatHandshake);
  await expect(client.request('request', send)).rejects.toThrow(uiText('client.localAgent.upgrade'));
  expect(frames).toHaveLength(0);
  await client.request('connect', chatHandshake);
  vi.mocked(invoke).mockRejectedValueOnce('client.localAgent.disabled');
  await expect(client.request('request', send)).rejects.toThrow(uiText('client.localAgent.disabled'));
  dispatch.onmessage(ticket);
  expect(sendRemoteMessage).not.toHaveBeenCalled();
});

it('preserves uploads and rejects nested envelopes, arbitrary methods and non-command operations', () => {
  const body = { ...send, attachments: [{ data: 'abc' }], images: ['data:image/png;base64,YQ=='] };
  const staged = stageBody('request', body);
  expect(staged).toMatchObject({ attachments: body.attachments, images: body.images });
  expect(stagedRequest({ ...command, body: staged }).body).toEqual(body);
  for (const input of [{ agentOperation: AGENT_STAGE }, { agentOperation: 'read' }, { agentMethod: 'connect' }]) {
    expect(() => stagedRequest({ ...command, body: { ...staged, ...input } })).toThrow(AGENT_UNCONFIRMED);
  }
  for (const operation of ['queueEnqueue', 'interrupt', 'steer', 'guiTerminalWrite', 'guiGitCommit', 'projectFileWrite',
    'guiAccountSelect', 'composerSet', 'guiCodexConfigSave', 'guiProjectSelect', 'guiCliSetPolicy']) {
    expect(isAgentCommand('request', { operation })).toBe(true);
  }
  for (const action of ['approve', 'create', 'send', 'editMessage', 'setMode', 'stop', 'queue']) {
    expect(isAgentCommand('request', { operation: 'cliGui', request: { action } })).toBe(true);
  }
  expect(isAgentCommand('request', { operation: 'guiTaskReview', action: 'run' })).toBe(true);
  expect(isAgentCommand('request', { operation: 'guiTaskReview', action: 'snapshot' })).toBe(false);
  for (const action of ['start', 'cancel', 'status', 'list']) {
    expect(isAgentCommand('request', { operation: 'modelFingerprint', request: { action } }))
      .toBe(action === 'start' || action === 'cancel');
  }
  for (const operation of ['claudeAccounts', 'antigravityAccounts']) {
    expect(isAgentCommand('request', { operation, request: { action: 'list' } })).toBe(false);
    expect(isAgentCommand('request', { operation, request: { action: 'submit' } })).toBe(true);
  }
  for (const action of ['activate', 'deactivate']) {
    expect(isAgentCommand('request', { operation: 'antigravityAccounts', request: { action } })).toBe(true);
  }
  expect(isAgentCommand('request', { operation: 'guiGroups', action: 'membersPage' })).toBe(false);
  expect(isAgentCommand('request', { operation: 'guiGroups', mutation: { action: 'assign' } })).toBe(true);
  expect(isAgentCommand('request', { operation: 'guiGitSettings' })).toBe(false);
  expect(isAgentCommand('request', { operation: 'guiGitSettings', autoMessage: false })).toBe(true);
  expect(isAgentCommand('request', { operation: 'cliGui', request: { action: 'read' } })).toBe(false);
  for (const operation of ['syncHistory', 'processDetails', 'guiGitDiff', 'projectFileRead', 'guiTerminalRead']) {
    expect(isAgentCommand('request', { operation })).toBe(false);
  }
});

it('preserves the longer Git timeout while reading a command outcome', async () => {
  vi.useFakeTimers();
  const rpc = new ChatRpc({ prefix: 'git', send: async () => {}, event: vi.fn() });
  const pending = rpc.request('request', { operation: AGENT_RESULT, ticket, agentOperation: 'guiGitAction' });
  await vi.advanceTimersByTimeAsync(120_000);
  rpc.receive({ kind: 'response', id: 'git:1', data: 'ready' });
  await expect(pending).resolves.toBe('ready');
  rpc.close();
});
