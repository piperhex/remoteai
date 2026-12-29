import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CliService } from './service';
import type { SessionClient } from './sessionClient';
import { projectKey } from '../../../shared/remote-chat/projectComputer';

const target = { engine: 'claude', id: 'native-session' } as const;
const edit = { ...target, action: 'editMessage', targetMessageId: 'old', messageId: 'replacement',
  text: 'New text', model: 'sonnet' } as const;
const mode = { ...target, action: 'setMode', mode: 'acceptEdits' } as const;
const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });

async function setup(labels = {}) {
  const root = await mkdtemp(join(tmpdir(), 'remoteai-session-test-'));
  const current = { id: target.id, provider: 'claude', model: 'sonnet', cwd: root, status: 'idle',
    updatedAt: '2026-12-11', pendingPermissions: [], currentModeId: 'default',
    labels: { remoteai: 'cli-gui', remoteaiClaudeAccount: 'native', ...labels },
    availableModes: ['plan', 'default', 'acceptEdits'].map(id => ({ id, label: id })),
    capabilities: { supportsRewindConversation: true } };
  let latest = 'old';
  const page = () => ({ agent: current, hasOlder: false, startCursor: { epoch: 'one', seq: 1 },
    entries: [{ seqStart: 1, seqEnd: 1, item: { type: 'user_message', text: 'Original', messageId: latest } }] });
  const controls = {
    changeMode: vi.fn(async (_id: string, value: string) => { current.currentModeId = value; }),
    rewindConversation: vi.fn(async () => { latest = ''; }),
  };
  const subscription = Object.assign(vi.fn(), { ready: Promise.resolve() });
  const changed = vi.fn();
  const stopState = vi.fn();
  const subscribe = vi.fn((_listener: (update: { kind: 'upsert' }) => void) => stopState);
  const timeline = vi.fn((_listener: () => void) => subscription);
  const agent = {
    id: current.id, current: () => current, status: 'idle', archivedAt: null as string | null,
    pendingPermissions: [] as { id: string }[], refresh: async () => ({ agent: current }),
    reload: vi.fn(async () => { latest = 'provider-id'; return { agent: current }; }),
    send: vi.fn(async (_text: string, input: { messageId: string }) => { latest = input.messageId; }),
    subscribe, timeline: { subscribe: timeline, refetch: vi.fn(async () => page()) },
  };
  const client = { agents: { ref: () => agent }, controls } as unknown as SessionClient;
  const service = new CliService({ root, connect: async () => client, close: async () => {}, install() {},
    status: async () => ({ status: 'ready', version: 'fixture' }),
    accountBridge: async () => { throw new Error('Unexpected proxy'); } }, changed);
  cleanup.push(async () => { await service.close(); await rm(root, { recursive: true, force: true }); });
  return { service, current, agent, controls, page, changed, stopState, subscription };
}

it('publishes status, permission and timeline changes once per watched agent and detaches both listeners', async () => {
  const { service, agent, changed, stopState, subscription } = await setup();
  await service.request({ ...target, action: 'read' });
  await service.request({ ...target, action: 'read' });
  expect(agent.subscribe).toHaveBeenCalledOnce();
  expect(agent.timeline.subscribe).toHaveBeenCalledOnce();
  const update = () => agent.subscribe.mock.calls[0][0]({ kind: 'upsert' });
  agent.status = 'running';
  update();
  agent.pendingPermissions.push({ id: 'confirm' });
  update();
  update();
  agent.pendingPermissions.length = 0;
  update();
  agent.timeline.subscribe.mock.calls[0][0]();
  expect(changed.mock.calls).toEqual(Array.from({ length: 4 }, () => [{ ...target, history: true }]));
  await service.close();
  expect(stopState).toHaveBeenCalledOnce();
  expect(subscription).toHaveBeenCalledOnce();
});

it('advertises session controls only for Claude and confirms a mode change with the running agent', async () => {
  const { service, controls, current } = await setup();
  expect(await service.request({ engine: 'claude', action: 'status' }))
    .toMatchObject({ editLastMessageV1: true, sessionModeV1: true });
  expect(await service.request({ engine: 'gemini', action: 'status' })).not.toHaveProperty('sessionModeV1');
  expect(await service.request({ ...target, action: 'catalog' }))
    .toMatchObject({ currentMode: 'default', modes: current.availableModes });
  await expect(service.request(mode)).resolves.toEqual({ currentMode: 'acceptEdits' });
  await service.request(mode);
  expect(controls.changeMode).toHaveBeenCalledExactlyOnceWith(target.id, 'acceptEdits');
  await expect(service.request({ ...mode, mode: 'unknown' })).rejects.toThrow('invalidRequest');
  controls.changeMode.mockResolvedValueOnce();
  await expect(service.request({ ...mode, mode: 'default' })).rejects.toThrow('requestFailed');
});

it('keeps device bindings, project grants, archives and handoff revisions in force', async () => {
  const phone = await setup({ remoteaiPhoneId: 'one' });
  await expect(phone.service.request(mode)).rejects.toThrow('invalidRequest');
  await expect(phone.service.request(edit)).rejects.toThrow('invalidRequest');
  expect(phone.controls.changeMode).not.toHaveBeenCalled();
  const remoteaiProject = projectKey('11111111-1111-4111-8111-111111111111', '/project');
  const { service, controls, agent, current } = await setup({ remoteaiProject });
  await expect(service.request({ ...mode, mode: 'plan' })).rejects.toThrow('invalidRequest');
  current.currentModeId = 'plan';
  await expect(service.request(mode)).rejects.toThrow('invalidRequest');
  current.currentModeId = 'default';
  await expect(service.request({ ...mode, revision: 1 })).rejects.toThrow('busy');
  await expect(service.request({ ...edit, revision: 1 })).rejects.toThrow('busy');
  agent.archivedAt = '2026-12-12';
  await expect(service.request(mode)).rejects.toThrow('busy');
  await expect(service.request(edit)).rejects.toThrow('busy');
  expect(controls.changeMode).not.toHaveBeenCalled();
  expect(controls.rewindConversation).not.toHaveBeenCalled();
});

it('does not rewind on stale targets, invalid models, pending decisions or queued sends', async () => {
  const { service, current, controls, agent } = await setup();
  await expect(service.request({ ...edit, targetMessageId: 'other' })).rejects.toThrow('busy');
  await expect(service.request({ ...edit, model: 'other' })).rejects.toThrow('invalidRequest');
  await expect(service.request({ ...edit, images: ['bad'] })).rejects.toThrow();
  current.capabilities.supportsRewindConversation = false;
  await expect(service.request(edit)).rejects.toThrow('invalidRequest');
  current.capabilities.supportsRewindConversation = true;
  agent.pendingPermissions.push({ id: 'decision' });
  await expect(service.request(edit)).rejects.toThrow('busy');
  agent.pendingPermissions.length = 0;
  await service.request({ ...target, action: 'send', text: 'Next', messageId: 'next', enqueue: true });
  await expect(service.request(edit)).rejects.toThrow('busy');
  expect(controls.rewindConversation).not.toHaveBeenCalled();
  expect(agent.send).not.toHaveBeenCalled();
});

it('serializes concurrent replacements and refuses the stale second request', async () => {
  const { service, controls, agent } = await setup();
  const results = await Promise.allSettled([service.request(edit), service.request({ ...edit, messageId: 'r2' })]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results).toContainEqual({ status: 'rejected', reason: new Error('client.cliGui.busy') });
  expect(controls.rewindConversation).toHaveBeenCalledExactlyOnceWith(target.id, 'old');
  expect(agent.send).toHaveBeenCalledOnce();
  expect(controls.rewindConversation).toHaveBeenCalledBefore(agent.send);
});

it('reopens a live query and rewinds the same turn under its replayed provider ID', async () => {
  const { service, controls, agent } = await setup();
  agent.status = 'running';
  await expect(service.request(edit)).resolves.toEqual({ ok: true });
  expect(agent.reload).toHaveBeenCalledExactlyOnceWith();
  expect(agent.reload).toHaveBeenCalledBefore(controls.rewindConversation);
  expect(controls.rewindConversation).toHaveBeenCalledExactlyOnceWith(target.id, 'provider-id');
  expect(controls.rewindConversation).toHaveBeenCalledBefore(agent.send);
});

it.each(['text', 'position'])('rejects a live edit if replay changes the last prompt %s', async difference => {
  const { service, controls, agent, page, current } = await setup();
  agent.status = 'running';
  agent.reload.mockImplementationOnce(async () => {
    const restored = page();
    if (difference === 'position') restored.entries.push(...page().entries);
    else restored.entries[0].item.text = 'Changed externally';
    agent.timeline.refetch.mockResolvedValue(restored);
    return { agent: current };
  });
  await expect(service.request(edit)).rejects.toThrow('busy');
  expect(controls.rewindConversation).not.toHaveBeenCalled();
  expect(agent.send).not.toHaveBeenCalled();
});

it('finds the latest user message behind tool pages and refuses a replay epoch change', async () => {
  const { service, controls, agent, page } = await setup();
  const tools = { ...page(), hasOlder: true, startCursor: { epoch: 'one', seq: 2 },
    entries: [{ seqStart: 2, seqEnd: 2, item: { type: 'tool_call', messageId: '', text: '' } }] };
  agent.timeline.refetch.mockResolvedValueOnce(tools)
    .mockResolvedValueOnce({ ...page(), startCursor: { epoch: 'two', seq: 1 } });
  await expect(service.request(edit)).rejects.toThrow('historyFailed');
  expect(controls.rewindConversation).not.toHaveBeenCalled();
  agent.timeline.refetch.mockResolvedValueOnce(tools);
  await expect(service.request(edit)).resolves.toEqual({ ok: true });
  expect(agent.send).toHaveBeenCalledExactlyOnceWith(edit.text, { messageId: edit.messageId });
});

it('does not resend an uncertain replacement or expose the intermediate rewind to a refresh', async () => {
  const { service, agent, controls } = await setup();
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  agent.send.mockImplementationOnce(async () => { await waiting; throw new Error('lost connection'); });
  const result = service.request(edit);
  await vi.waitFor(() => expect(agent.send).toHaveBeenCalledOnce());
  const read = service.request({ ...target, action: 'read' });
  await new Promise(resolve => setTimeout(resolve, 10));
  expect(agent.timeline.refetch).toHaveBeenCalledOnce();
  finish();
  await expect(result).resolves.toEqual({ ok: false });
  await read;
  expect(controls.rewindConversation).toHaveBeenCalledOnce();
  expect(agent.send).toHaveBeenCalledOnce();
});
