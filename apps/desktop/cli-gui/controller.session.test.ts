import { expect, it } from 'vitest';
import { CliController } from '../../../shared/cli-gui/controller';
import { phoneTransport } from '../../../shared/cli-gui/phoneTransport';
import { lastClaudeMessage } from '../../../shared/cli-gui/sessionActions';
import { canChangeMode, modeOptions } from '../../../shared/cli-gui/sessionModes';
import { changeCliSetting, cliSettingsFields } from '../../../shared/cli-gui/settingsFields';
import { conversationThread } from '../../../shared/cli-gui/threadTimeline';
import { lastUserMessage } from '../../../shared/chat/latestUserMessage';
import { projectKey } from '../../../shared/remote-chat/projectComputer';
import type { CliEntry, CliHistory, CliRequest, CliSession, CliTransport } from '../../../shared/cli-gui/types';

const image = 'data:image/png;base64,aGVsbG8=';
const more = 'data:image/jpeg;base64,dGVzdA==';
const note = { kind: 'file', name: 'note.md', path: '/tmp/note.md' } as const;
const modes = ['default', 'acceptEdits', 'plan'].map(id => ({ id, label: id }));

function setup() {
  const session: CliSession = { id: 'claude-session', engine: 'claude', model: 'sonnet', title: 'Test', cwd: '/tmp',
    status: 'idle', archived: false, permissions: [], updatedAt: '2026-12-11', currentMode: 'default' };
  const entry: CliEntry = { id: '1', first: 1, last: 1, role: 'user', text: 'Original', messageId: 'original' };
  const history: CliHistory = { session, entries: [entry], hasOlder: false, cursor: { epoch: 'test', seq: 1 } };
  const calls: CliRequest[] = [];
  const responses = { mode: 'ok', edit: 'ok' };
  const transport: CliTransport = { subscribe: () => () => {}, request: async <T>(input: CliRequest) => {
    calls.push(input);
    if (input.action === 'image') return image as T;
    if (input.action === 'read') return structuredClone(history) as T;
    if (input.action === 'setMode') {
      if (responses.mode !== 'ok') throw new Error(responses.mode);
      session.currentMode = input.mode;
      return { currentMode: session.currentMode } as T;
    }
    if (input.action === 'editMessage') {
      if (responses.edit === 'lost') throw new Error('client.cliGui.connectionFailed');
      return { ok: responses.edit === 'ok' } as T;
    }
    throw new Error('Unexpected request: ' + input.action);
  } };
  const controller = new CliController(transport, () => 'replacement');
  controller.patch({ engine: 'claude', selected: { ...session }, origin: { ...session }, history,
    mode: 'default', model: session.model, effort: 'none',
    runtime: { claude: { status: 'ready', version: 'test', editLastMessageV1: true, sessionModeV1: true } },
    catalog: { models: [{ id: session.model, label: 'Sonnet' }], modes, status: 'ready' } });
  return { controller, session, entry, history, transport, calls, responses, state: controller.getSnapshot };
}

it('confirms live mode changes across devices and never mutates old hosts', async () => {
  const { controller, state, session, calls, responses } = setup();
  session.status = 'running';
  await controller.refresh(true);
  const access = (online = true) => cliSettingsFields(state(), online).find(item => item.field === 'access');
  expect(access()?.disabled).toBe(false);
  expect(access(false)?.disabled).toBe(true);
  await changeCliSetting(controller, 'access', 'acceptEdits');
  expect(state().mode).toBe('acceptEdits');
  session.currentMode = 'plan';
  await controller.refresh(true);
  expect(state().mode).toBe('plan');
  responses.mode = 'client.cliGui.busy';
  await controller.changeMode('default');
  expect(state()).toMatchObject({ mode: 'plan', error: 'client.cliGui.busy', busy: false });
  controller.patch({ runtime: { claude: { status: 'ready', version: 'older' } } });
  expect(canChangeMode(state())).toBe(false);
  expect(lastClaudeMessage(state())).toBeUndefined();
  await controller.changeMode('default');
  expect(calls.filter(call => call.action === 'setMode')).toHaveLength(2);
  controller.patch({ selected: null, origin: undefined, history: null });
  await controller.changeMode('default');
  expect(state().mode).toBe('default');
  expect(calls.filter(call => call.action === 'setMode')).toHaveLength(2);
});

it('disables both operations while detached or viewing stale history', async () => {
  const { state, controller, calls, history, session } = setup();
  const target = lastClaudeMessage(state())!.target;
  for (const page of [null, { ...history, session: { ...session, id: 'stale' } }]) {
    controller.patch({ history: page });
    expect(canChangeMode(state())).toBe(false);
    expect(lastClaudeMessage(state())).toBeUndefined();
    await controller.changeMode('acceptEdits');
    await controller.editMessage({ ...target, text: 'New' }, { recovered: new Map() });
  }
  expect(calls.filter(call => ['setMode', 'editMessage'].includes(call.action))).toHaveLength(0);
});

it('restricts third-computer grants even before the new conversation reloads its catalog', async () => {
  const { controller, state, session, calls } = setup();
  const cwd = projectKey('11111111-1111-4111-8111-111111111111', '/project');
  controller.patch({ selected: { ...session, cwd, currentMode: 'plan' }, mode: 'plan' });
  expect(modeOptions(state()).map(item => item.id)).toEqual(['plan']);
  expect(canChangeMode(state())).toBe(false);
  await controller.changeMode('default');
  controller.patch({ selected: { ...session, cwd }, mode: 'default' });
  expect(modeOptions(state()).map(item => item.id)).toEqual(['default', 'acceptEdits']);
  await controller.changeMode('plan');
  expect(calls).toEqual([]);
});

it('edits only the visible last user item and carries retained images and files into the replacement', async () => {
  const { controller, state, entry, history, calls } = setup();
  entry.images = ['remove', 'keep'];
  entry.attachments = [note];
  const thread = conversationThread({ history })!;
  const target = lastClaudeMessage(state())!.target;
  const last = lastUserMessage({ turns: thread.turns! })!;
  expect(target).toEqual({ threadId: thread.id, turnId: last.turnId, itemId: last.item.id });
  const edit = { ...target, text: 'Edited', removedImageIndexes: [0], images: [more] };
  await expect(controller.editMessage({ ...edit, itemId: 'stale' }, { recovered: new Map() })).resolves.toBe(false);
  expect(calls.some(call => call.action === 'editMessage')).toBe(false);
  await expect(controller.editMessage(edit, { recovered: new Map() })).resolves.toBe(true);
  expect(calls.filter(call => call.action === 'image')).toEqual([
    { action: 'image', engine: 'claude', id: history.session.id, source: 'keep' },
  ]);
  expect(calls.find(call => call.action === 'editMessage')).toMatchObject({
    id: history.session.id, targetMessageId: 'original', messageId: 'replacement', images: [image, more],
    attachments: [note], text: 'Edited', effort: undefined,
  });
});

it('uses the visible root draft key and native target when Claude is attached to a Codex conversation', async () => {
  const { controller, history, state, calls } = setup();
  const link = { sessions: { codex: 'codex-id', claude: history.session.id },
    segments: [{ engine: 'codex' as const, through: 'seed' }, { engine: 'claude' as const }] };
  controller.patch({ origin: undefined, codexId: 'codex-id', links: [link] });
  const target = lastClaudeMessage(state())!.target;
  expect(target.threadId).toBe('codex-id');
  await controller.editMessage({ ...target, text: 'Revised' }, { recovered: new Map(), context: 'prior' });
  await controller.changeMode('acceptEdits');
  expect(calls.filter(call => ['editMessage', 'setMode'].includes(call.action))).toMatchObject([
    { action: 'editMessage', id: history.session.id, revision: 2, context: 'prior' },
    { action: 'setMode', id: history.session.id, revision: 2 },
  ]);
});

it.each(['rejected', 'lost'])('recovers a %s replacement without automatically sending a second copy', async result => {
  const { controller, state, calls, responses } = setup();
  responses.edit = result;
  const edit = { ...lastClaudeMessage(state())!.target, text: 'Recover me' };
  const recovered = new Map();
  await expect(controller.editMessage(edit, { recovered })).resolves.toBe(false);
  expect(state().error).toBe('client.composer.couldNotConfirmWhetherTheMessageWasSentYourEdits');
  expect(recovered.get(edit.threadId)).toMatchObject({ text: 'Recover me' });
  expect(calls.filter(call => call.action === 'editMessage' || call.action === 'send')).toHaveLength(1);
});

it('does not allow edits on archived, pending, queued, older or unidentifiable history', () => {
  const { state, session, history } = setup();
  const archived = { ...session, archived: true };
  expect(lastClaudeMessage({ ...state(), selected: archived })).toBeUndefined();
  expect(lastClaudeMessage({ ...state(), olderView: history })).toBeUndefined();
  expect(lastClaudeMessage({ ...state(), selected: { ...session, permissionCount: 1 } })?.disabled).toBe(true);
  const queued = { id: 'q', text: 'next', busy: false, imageCount: 0, attachmentCount: 0 };
  expect(lastClaudeMessage({ ...state(), history: { ...history, queue: [queued] } })?.disabled).toBe(true);
  history.entries.push({ id: '2', first: 2, last: 2, role: 'user', text: 'Missing provider id' });
  expect(lastClaudeMessage(state())).toBeUndefined();
});

it('keeps the selected phone on both new operations and rejects offline actions', async () => {
  const { transport, calls } = setup();
  const device = { deviceId: 'phone', name: 'Phone', platform: 'android', online: true };
  const scoped = phoneTransport(transport, device.deviceId, () => device);
  const engine = 'claude';
  const requests: CliRequest[] = [{ engine, id: 'session', action: 'setMode', mode: 'default' },
    { engine, id: 'session', action: 'editMessage', targetMessageId: 'before', messageId: 'after', text: 'Edited' }];
  for (const request of requests) await scoped.request(request);
  expect(calls.map(call => call.phone?.deviceId)).toEqual(['phone', 'phone']);
  device.online = false;
  for (const request of requests) await expect(scoped.request(request)).rejects.toThrow('offline');
  expect(calls).toHaveLength(2);
});
