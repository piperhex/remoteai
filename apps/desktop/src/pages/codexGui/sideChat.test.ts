// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { GuiEvent, Turn } from '../../../../../shared/conversation/types';
import type { SideChatClient, SideChatRequest } from '../../../../../shared/conversation/sideChat/protocol';
import { SideChatSessions } from '../../../../../shared/conversation/sideChat/session';

const options = { settings: { model: 'test-model', effort: 'high' }, cwd: 'C:/work' };
const active: Turn = { id: 'answer', status: 'inProgress', items: [] };
const done: Turn = { ...active, status: 'completed', items: [{ type: 'agentMessage', id: 'item', text: 'done' }] };

function fixture() {
  const listeners = new Set<(event: GuiEvent) => void>();
  const requests: SideChatRequest[] = [];
  const api = vi.fn(async (body: SideChatRequest): Promise<unknown> => {
    switch (body.action) {
      case 'list': return { supported: true, data: [], nextCursor: null };
      case 'create': return { supported: true, id: 'side' };
      case 'send': return { turn: active };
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
  const emit = (threadId: string, child: string, turn: Turn) => {
    const sideChat = { method: 'turn/completed', params: { threadId: child, turn } };
    for (const listener of listeners) listener({ method: 'thread/sideChat', params: { threadId, sideChat } });
  };
  return { sessions, session, close, api, requests, emit, listeners };
}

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
