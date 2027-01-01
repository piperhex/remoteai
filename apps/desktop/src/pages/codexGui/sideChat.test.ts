// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { GuiEvent, Turn } from '../../../../../shared/conversation/types';
import type { SideChatClient, SideChatRequest } from '../../../../../shared/conversation/sideChat/protocol';
import { SideChatSessions } from '../../../../../shared/conversation/sideChat/session';
import { processText, sideActivity, sideChatGroups } from '../../../../../shared/conversation/sideChat/process';
import { testModels } from '../../../../../shared/conversation/testing/models';

const options = { settings: { model: 'test-model', effort: 'high' }, cwd: 'C:/work' };
const active: Turn = { id: 'answer', status: 'inProgress', items: [] };
const done: Turn = { ...active, status: 'completed', items: [{ type: 'agentMessage', id: 'item', text: 'done' }] };
const photo = { id: 'photo', url: 'data:image/png;base64,iVBORw0KGgo=' };

function fixture() {
  const listeners = new Set<(event: GuiEvent) => void>();
  const requests: SideChatRequest[] = [];
  const api = vi.fn(async (body: SideChatRequest): Promise<unknown> => {
    switch (body.action) {
      case 'list': return { supported: true, data: [], nextCursor: null };
      case 'create': return { supported: true, id: 'side' };
      case 'send': return { turn: active };
      case 'respond': return {};
      case 'interrupt': return {};
      case 'read': return { thread: { id: body.sideId, turns: [done] }, nextCursor: null };
    }
  });
  const client: SideChatClient = {
    request: async <T,>(body: SideChatRequest) => { requests.push(body); return await api(body) as T; },
    subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const sessions = new SideChatSessions(client);
  const session = sessions.get('main');
  const close = session.activate();
  const publish = (sideChat: GuiEvent, threadId = 'main') => {
    for (const listener of listeners) listener({ method: 'thread/sideChat', params: { threadId, sideChat } });
  };
  const emit = (threadId: string, child: string, turn: Turn) =>
    publish({ method: 'turn/completed', params: { threadId: child, turn } }, threadId);
  return { sessions, session, close, api, requests, emit, publish, listeners };
}

it('ignores blank progress and private reasoning, keeping the last unphased reply outside the group', () => {
  const groups = sideChatGroups({ ...done, items: [
    { type: 'agentMessage', id: 'before', text: 'first' },
    { type: 'reasoning', id: 'internal', content: ['hidden'], summary: [' '] },
    { type: 'plan', id: 'empty', text: '' },
    { type: 'agentMessage', id: 'final', text: 'last' },
    { type: 'agentMessage', id: 'blank', text: ' ' },
  ] });
  expect(groups.map(group => [group.type, group.items.map(item => item.id)]))
    .toEqual([['work', ['before']], ['message', ['final']]]);
});

it.each([
  ['inProgress', null, 'client.mobile.running'], ['failed', -1, 'client.mobile.runFailed'],
  ['completed', 1, 'client.mobile.runFailed'], ['completed', 0, 'client.mobile.ran'],
  ['declined', -1, 'client.chat.declined'], ['interrupted', 130, 'client.chat.stopped'],
] as const)('shows %s with exit %s and keeps status-only rows closed', (status, exitCode, key) => {
  const item = { id: 'cmd', type: 'commandExecution', status, exitCode };
  const view = sideActivity({ ...item, command: "pwsh -c 'git status'" }, key => key);
  expect(view).toEqual({ title: key + ' · git status', expandable: true, failed: key === 'client.mobile.runFailed' });
  expect(sideActivity(item, key => key).expandable).toBe(false);
});

it('merges side progress and command lifecycle events without duplicating the final answer', async () => {
  const { session, publish, emit } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  session.draft('question');
  await session.send(options);
  const params = { threadId: 'side', turnId: 'answer' };
  const detailsRef = { ...params, itemId: 'cmd' };
  const start = { id: 'cmd', type: 'commandExecution', status: 'inProgress', commandPreview: 'git status', detailsRef };
  publish({ method: 'item/reasoning/summaryTextDelta', params: { ...params, itemId: 'summary', delta: 'Check' } });
  publish({ method: 'item/reasoning/summaryTextDelta', params: { ...params, itemId: 'summary', delta: ' files' } });
  publish({ method: 'item/plan/delta', params: { ...params, itemId: 'plan', delta: 'Inspect changes' } });
  publish({ method: 'item/started', params: { ...params, item: {
    id: 'progress', type: 'agentMessage', phase: 'commentary',
  } } });
  publish({ method: 'item/agentMessage/delta', params: { ...params, itemId: 'progress', delta: 'ok' } });
  publish({ method: 'item/started', params: { ...params, item: start } });
  const groups = () => sideChatGroups(session.snapshot().messages!.turns[0]);
  expect(groups()).toHaveLength(1);
  expect(groups()[0].items.map(processText)).toEqual(['Check files', 'Inspect changes', 'ok', undefined]);
  const failed = { ...start, status: 'failed', exitCode: -1 };
  publish({ method: 'item/completed', params: { ...params, item: failed } });
  publish({ method: 'item/started', params: { ...params, item: start } });
  const final = { id: 'final', type: 'agentMessage', phase: 'final_answer' as const, text: 'ok' };
  publish({ method: 'item/completed', params: { ...params, item: final } });
  emit('main', 'side', { ...done, items: [] });
  expect(groups().map(group => group.type)).toEqual(['work', 'message']);
  expect(groups()[0].items).toHaveLength(4);
  expect(groups()[0].items.at(-1)).toMatchObject(failed);
  expect(groups()[1].items).toEqual([final]);
});

it('keeps earlier activities when a child command completes during the initial history read', async () => {
  const { session, publish, api } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  const params = { threadId: 'side', turnId: 'answer' };
  const command = { id: 'cmd', type: 'commandExecution', status: 'inProgress', commandPreview: 'git status' };
  api.mockImplementationOnce(async () => {
    publish({ method: 'item/completed', params: { ...params, item: { ...command, status: 'completed' } } });
    const items = [
      { id: 'user', type: 'userMessage', text: 'test' }, { id: 'a', type: 'plan', text: 'Check' }, command,
    ];
    return { thread: { id: 'side', turns: [{ ...active, items }] }, nextCursor: 'older' };
  });
  await session.select('side');
  const items = session.snapshot().messages!.turns[0].items;
  expect(items.map(item => item.id)).toEqual(['user', 'a', 'cmd']);
  expect(items.at(-1)?.status).toBe('completed');
  expect(session.snapshot().older).toBe('older');
});

it('forks lazily once, checks both ids and can only stop the side turn', async () => {
  const { session, emit, requests, close, listeners } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  expect(requests.map(row => row.action)).toEqual(['list']);
  session.draft('quick question');
  await Promise.all([session.send(options), session.send(options)]);
  expect(requests.map(row => row.action)).toEqual(['list', 'create', 'send']);
  expect(requests[1]).toMatchObject({ model: 'test-model', cwd: 'C:/work' });
  expect(requests[2]).toMatchObject({ threadId: 'main', sideId: 'side', text: 'quick question', effort: 'high' });
  emit('unrelated', 'side', done);
  emit('main', 'another', done);
  expect(session.snapshot().messages?.activeTurn).toBe('answer');
  await session.stop();
  expect(requests[3]).toEqual({ operation: 'sideChat', action: 'interrupt', threadId: 'main',
    sideId: 'side', turnId: 'answer' });
  session.draft('follow-up');
  await session.send(options);
  expect(requests.filter(row => row.action === 'create')).toHaveLength(1);
  emit('main', 'side', done);
  expect(session.snapshot().messages?.activeTurn).toBeNull();
  close?.();
  expect(listeners.size).toBe(0);
});

it('inherits current access until explicitly overridden and scopes it independently of model and draft', async () => {
  const { session, requests, emit, sessions } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  const main = { settings: { ...options.settings, access: 'workspace-write' as const } };
  session.chooseModel({ model: 'other', effort: 'medium' });
  session.draft('first');
  await session.send(main);
  expect(requests.slice(1).map(request => 'access' in request && request.access))
    .toEqual(['workspace-write', 'workspace-write']);
  emit('main', 'side', done);
  session.draft('inherit again');
  await session.send({ settings: { ...main.settings, access: 'read-only' } });
  expect(requests.at(-1)).toMatchObject({ model: 'other', access: 'read-only' });
  emit('main', 'side', done);
  session.chooseAccess('danger-full-access');
  session.draft('next');
  await session.send(main);
  expect(requests.at(-1)).toMatchObject({ model: 'other', access: 'danger-full-access' });
  emit('main', 'side', done);
  await session.select();
  expect(session.snapshot().access).toBeUndefined();
  expect(sessions.get('other').snapshot().access).toBeUndefined();
  session.chooseAccess('read-only');
  await session.select('side');
  expect(session.snapshot().access).toBe('danger-full-access');
  expect(main.settings.access).toBe('workspace-write');
});

it('retains a side access choice and dictated text on failure without sending either to another draft', async () => {
  const { session, requests, api } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  session.chooseAccess('read-only');
  session.draft('original');
  session.appendDictation('   ');
  session.appendDictation('  new words  ');
  session.addImages([photo]);
  api.mockResolvedValueOnce({ supported: true, id: 'side' }).mockRejectedValueOnce(new Error('offline'));
  await session.send(options);
  expect(requests[1]).toMatchObject({ action: 'create', access: 'read-only' });
  expect(requests[2]).toMatchObject({ action: 'send', access: 'read-only', text: 'original\nnew words' });
  expect(session.snapshot()).toMatchObject({ access: 'read-only', draft: 'original\nnew words', images: [photo] });
  await session.select();
  expect(session.snapshot()).toMatchObject({ access: undefined, draft: '' });
  await session.select('side');
  await session.send({ ...options, accessSupported: false });
  expect(requests.at(-1)).not.toHaveProperty('access');
  expect(requests.at(-1)).toMatchObject({ action: 'send', localTools: true });
});

it('routes approval requests and responses only to the verified open child', async () => {
  const { session, requests, api, emit, publish } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  session.draft('question');
  await session.send(options);
  const approval = { method: 'item/fileChange/requestApproval', id: 7,
    params: { threadId: 'side', turnId: 'answer' } };
  publish({ ...approval, params: { threadId: 'other' } });
  await session.respond({ id: 7, decision: 'accept' });
  expect(requests).toHaveLength(3);
  publish(approval);
  publish(approval);
  expect(session.snapshot().approvals).toEqual([approval]);
  await session.respond({ id: 7, decision: 'decline' });
  expect(requests.at(-1)).toEqual({ operation: 'sideChat', threadId: 'main', sideId: 'side',
    action: 'respond', requestId: 7, decision: 'decline' });
  expect(session.snapshot().approvals).toHaveLength(0);
  api.mockResolvedValueOnce({ thread: { id: 'side', turns: [active] }, nextCursor: null, approvals: [approval] });
  await session.read();
  expect(session.snapshot().approvals).toEqual([approval]);
  publish({ method: 'serverRequest/resolved', params: { threadId: 'side', requestId: 7 } });
  expect(session.snapshot().approvals).toHaveLength(0);
  publish(approval);
  publish({ ...approval, id: 8, params: { threadId: 'side' } });
  emit('main', 'side', done);
  expect(session.snapshot().approvals).toHaveLength(0);
});

it('keeps a compact one-line title without truncating the submitted text', async () => {
  const { session, requests } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  const text = '项目\n  ' + '📷'.repeat(90);
  session.draft(text);
  await session.send(options);
  expect(session.snapshot().messages?.thread.preview).toEqual('项目 ' + '📷'.repeat(45));
  expect(requests.at(-1)).toMatchObject({ action: 'send', text });
});

it('does not revive a turn completed before its acknowledgement or a slow history read', async () => {
  const { session, emit, api } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  api.mockResolvedValueOnce({ supported: true, id: 'side' }).mockImplementationOnce(async () => {
    emit('main', 'side', done);
    return { turn: active };
  });
  session.draft('question');
  await session.send(options);
  expect(session.snapshot().messages?.activeTurn).toBeNull();
  api.mockImplementationOnce(async () => {
    emit('main', 'side', done);
    return { thread: { id: 'side', turns: [active] } };
  });
  await session.read();
  expect(session.snapshot().messages?.turns).toHaveLength(1);
  expect(session.snapshot().messages?.activeTurn).toBeNull();
});

it('retains separate drafts when switching between parents and between side chats', async () => {
  const first = fixture();
  await vi.waitFor(() => expect(first.session.snapshot().loading).toBe(false));
  first.session.draft('draft for new chat');
  await first.session.select('existing');
  first.session.draft('draft for existing chat');
  first.close?.();
  first.session.release();
  expect(first.sessions.get('other').snapshot().draft).toBe('');
  const back = first.sessions.get('main');
  const close = back.activate();
  await vi.waitFor(() => expect(back.snapshot().messages?.turns).toHaveLength(1));
  expect(back.snapshot().draft).toBe('draft for existing chat');
  await back.select();
  expect(back.snapshot().draft).toBe('draft for new chat');
  close?.();
});

it('sends image-only questions on the selected model, retaining the choice independently of the parent', async () => {
  const { session, requests, emit, sessions } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  const selection = { model: 'next-model', effort: 'low' };
  const main = { settings: { model: 'gpt-test', effort: 'high' }, models: testModels };
  session.chooseModel(selection);
  session.addImages([photo]);
  await session.send(main);
  expect(requests[1]).toMatchObject({ action: 'create', model: selection.model, localTools: true });
  expect(requests[2]).toMatchObject({ action: 'send', sideId: 'side', text: '', ...selection,
    images: [photo.url], localTools: true });
  expect(session.snapshot()).toMatchObject({ draft: '', images: [], selection });
  expect(main.settings).toEqual({ model: 'gpt-test', effort: 'high' });
  emit('main', 'side', done);
  session.addImages([photo]);
  session.draft('attached');
  await session.select();
  expect(session.snapshot()).toMatchObject({ images: [], draft: '', selection: undefined });
  expect(sessions.get('other').snapshot()).toMatchObject({ images: [], selection: undefined });
  await session.select('side');
  expect(session.snapshot()).toMatchObject({ images: [photo], draft: 'attached', selection });
  session.removeImage(photo.id);
  await session.send(main);
  expect(requests.at(-1)).toMatchObject({ ...selection, action: 'send', text: 'attached' });
  expect(requests.at(-1)).not.toHaveProperty('images');
});

it('restores the effort from a grouped model until another side model is chosen', async () => {
  const { session, requests, emit } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  const settings = { model: 'gpt-test-low', effort: 'high' };
  const models = testModels.map(model => ({ ...model, effortSuffix: model.model === 'gpt-test' }));
  session.draft('inherited');
  await session.send({ settings, models });
  expect(requests.at(-1)).toMatchObject({ action: 'send', model: 'gpt-test', effort: 'low' });
  emit('main', 'side', done);
  session.chooseModel({ model: 'next-model', effort: 'high' });
  session.draft('my choice');
  await session.send({ settings, models });
  expect(requests.at(-1)).toMatchObject({ action: 'send', model: 'next-model', effort: 'high' });
  expect(settings).toEqual({ model: 'gpt-test-low', effort: 'high' });
});

it('permits text with the main settings if a reconnected host no longer supports side models', async () => {
  const { session, requests } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  session.chooseModel({ model: 'next-model', effort: 'low' });
  session.addImages([photo]);
  session.draft('send this after removing the image');
  await session.send({ ...options, enhanced: false });
  expect(requests).toHaveLength(1);
  session.removeImage(photo.id);
  await session.send({ ...options, enhanced: false });
  expect(requests.at(-1)).toMatchObject({ ...options.settings, action: 'send',
    text: 'send this after removing the image' });
  expect(requests.at(-1)).not.toHaveProperty('localTools');
  expect(requests.at(-1)).not.toHaveProperty('images');
});

it('keeps the complete draft on failure and rejects stale, oversized or legacy submissions', async () => {
  const { session, api, requests } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  expect(() => session.addImages(Array(9).fill(photo))).toThrow();
  expect(() => session.addImages([{ ...photo, url: '/private.png' }])).toThrow();
  session.addImages([photo]);
  session.draft('keep this');
  const selection = { model: 'next-model', effort: 'high' };
  session.chooseModel(selection);
  await session.send({ ...options, enhanced: false });
  await session.send({ ...options, models: testModels.slice(0, 1) });
  expect(requests).toHaveLength(1);
  api.mockResolvedValueOnce({ supported: true, id: 'side' }).mockRejectedValueOnce(new Error('offline'));
  await session.send({ ...options, models: testModels });
  expect(session.snapshot()).toMatchObject({ draft: 'keep this', images: [photo], selection,
    issue: 'client.sideChat.sendFailed' });
  await session.send({ ...options, models: testModels });
  expect(requests.filter(row => row.action === 'create')).toHaveLength(1);
  expect(requests.at(-1)).toMatchObject({ images: [photo.url], text: 'keep this' });
});

it('continues to use the original text-only payload with a legacy host', async () => {
  const { session, requests } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  session.draft('text');
  await session.send({ ...options, enhanced: false });
  expect(requests[1]).not.toHaveProperty('localTools');
  expect(requests[2]).toEqual({ operation: 'sideChat', threadId: 'main', action: 'send',
    sideId: 'side', text: 'text', ...options.settings });
});

it('rejects a returned parent id, keeps failed drafts and never falls back to a main message', async () => {
  const { session, requests, api } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  session.draft('keep me');
  api.mockResolvedValueOnce({ supported: true, id: 'main' });
  await session.send(options);
  expect(session.snapshot()).toMatchObject({ draft: 'keep me', issue: 'client.sideChat.sendFailed' });
  expect(requests.map(row => row.action)).toEqual(['list', 'create']);
  api.mockResolvedValueOnce({ supported: false });
  await session.send(options);
  expect(session.snapshot().unavailable).toBe(true);
  expect(requests.every(row => row.operation === 'sideChat')).toBe(true);
});

it('discards a late recovery page when another side chat is already open', async () => {
  const { session, api } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  await session.select('previous');
  let finish!: (page: unknown) => void;
  api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const late = session.read(undefined, true);
  await session.select('next');
  expect(session.snapshot().messages?.turns[0].id).toBe('answer');
  finish({ thread: { id: 'previous', turns: [active] }, nextCursor: 'wrong' });
  await late;
  expect(session.snapshot().messages?.thread.id).toBe('next');
  expect(session.snapshot().messages?.activeTurn).toBeNull();
  expect(session.snapshot().older).toBeNull();
});

it('continues a pending first send exactly once across a fast parent switch', async () => {
  const { session, sessions, close, api, requests } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  let finish!: (result: unknown) => void;
  api.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  session.draft('question');
  const sending = session.send(options);
  close?.();
  session.release();
  const back = sessions.get('main');
  const stop = back.activate();
  await back.send(options);
  finish({ supported: true, id: 'child' });
  await sending;
  expect(requests.map(request => request.action)).toEqual(['list', 'create', 'send']);
  expect(back.snapshot().messages?.thread).toMatchObject({ id: 'child', preview: 'question' });
  expect(back.snapshot().draft).toBe('');
  stop?.();
});

it('recovers a reply missed while the drawer was closed during an image upload', async () => {
  const { session, close, emit, api, requests } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  let finish!: (result: unknown) => void;
  api.mockResolvedValueOnce({ supported: true, id: 'side' })
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  session.addImages([photo]);
  const sending = session.send(options);
  await vi.waitFor(() => expect(requests.at(-1)?.action).toBe('send'));
  close?.();
  session.release();
  emit('main', 'side', done);
  const hide = session.activate();
  await Promise.resolve();
  finish({ turn: active });
  await sending;
  await vi.waitFor(() => expect(session.snapshot().messages?.turns).toEqual([done]));
  expect(session.snapshot().messages?.activeTurn).toBeNull();
  expect(session.snapshot().images).toHaveLength(0);
  expect(requests.map(request => request.action)).toEqual(['list', 'create', 'send', 'read']);
  hide?.();
});

it('keeps pages ordered without duplicates and rejects a mismatched result', async () => {
  const { session, api } = fixture();
  await vi.waitFor(() => expect(session.snapshot().loading).toBe(false));
  api.mockResolvedValueOnce({ thread: { id: 'side', turns: [done] }, nextCursor: 'older' });
  await session.select('side');
  api.mockResolvedValueOnce({ thread: { id: 'side', turns: [{ ...done, id: 'first' }, done] }, nextCursor: null });
  await session.read('older');
  expect(session.snapshot().messages?.turns.map(turn => turn.id)).toEqual(['first', 'answer']);
  api.mockResolvedValueOnce({ thread: { id: 'main', turns: [active] } });
  await session.read();
  expect(session.snapshot().issue).toBe('client.sideChat.openFailed');
  expect(session.snapshot().messages?.activeTurn).toBeNull();
});
