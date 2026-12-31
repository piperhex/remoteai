// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { ConversationHistory } from './conversationHistory';
import { guiApi } from '../../../../../shared/conversation/api';
import { conversation, reduceEvent } from '../../../../../shared/conversation/events';
import { sliceHistory } from '../../../../../shared/remote-chat/historyPage';
import type { GuiState, Thread } from '../../../../../shared/conversation/types';
import { ThreadScrollPositions } from '../../../../../shared/chat/threadScrollPosition';
import type { GuiReadingPosition } from './guiReadingPosition';

vi.mock('../../../../../shared/conversation/api', () => ({ guiApi: { request: vi.fn() } }));
const source: Thread = { id: 'chat', cwd: '', preview: '', updatedAt: 1,
  turns: [{ id: 'turn', status: 'completed', items: Array.from({ length: 35 }, (_, index) => ({
    id: `item-${index}`, type: 'agentMessage', phase: 'final_answer', text: `Message ${index}`,
  })) }] };
let state: GuiState;
let history: ConversationHistory;
let positions: ThreadScrollPositions<GuiReadingPosition>;
beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear();
  positions = new ThreadScrollPositions();
  state = { conversations: {}, approvals: [], threadReadState: {} } as unknown as GuiState;
  history = new ConversationHistory({ getSnapshot: () => state, patch: patch => { state = { ...state, ...patch }; },
    markRead: vi.fn(), loaded: vi.fn(), positions });
  vi.mocked(guiApi.request).mockImplementation(async request => {
    if (request.operation !== 'read' || !request.window) throw new Error('Expected paged read');
    return sliceHistory(source, request.window);
  });
});
const ids = () => state.conversations.chat.turns.flatMap(turn => turn.items.map(item => item.id));

it.each(['select', 'loadRemote'])('honors cancellation during an uncached %s read', async entry => {
  const turn = { ...source.turns![0], status: 'failed', error: { eventId: 'err', message: 'connection' },
    connectionRetry: { errorId: 'err', retryAtMs: Date.now() + 5000, attempt: 3 } };
  vi.mocked(guiApi.request).mockResolvedValueOnce(sliceHistory({ ...source, turns: [turn] }));
  const loading = entry === 'select' ? history.select('chat', () => true) : history.loadRemote('chat');
  history.receive({ method: 'turn/connectionRetry/cleared', params: {
    threadId: 'chat', turnId: turn.id, errorId: 'err',
  } });
  await loading;
  const loaded = state.conversations.chat.turns[0];
  expect(loaded.connectionRetry).toBeUndefined();
  expect(loaded.error?.eventId).toBe('err');
});

it('keeps the reading window for cached history and requests just the latest page after eviction', async () => {
  state.conversations.chat = { ...conversation(source), historyPage: {
    hasMore: false, start: { turnId: 'turn', itemId: 'item-0' },
  } };
  const start = { turnId: 'turn', itemId: 'item-4' };
  positions.remember('chat', { messageId: 'item-8', top: -16, offset: 250, start });
  await history.select('chat', () => true);
  expect(positions.get('chat')?.messageId).toBe('item-8');
  state.conversations = {};
  await history.select('chat', () => true);
  expect(ids()).toHaveLength(10);
  expect(guiApi.request).toHaveBeenLastCalledWith({ operation: 'read', threadId: 'chat',
    window: { start: undefined, deferProcesses: true } });
  expect(positions.get('chat')).toBeUndefined();
});

it('uses the offset in the same window after its anchored message is removed', async () => {
  const { thread, page } = sliceHistory(source);
  state.conversations.chat = { ...conversation(thread), historyPage: page };
  const reading = { messageId: 'removed', top: -16, offset: 250, start: page.start };
  positions.remember('chat', reading);
  await history.select('chat', () => true);
  expect(positions.get('chat')).toEqual({ ...reading, messageId: undefined });
});

it('anchors to a surviving message within the latest page after the original window is evicted', async () => {
  const reading = { messageId: 'item-29', top: -16, offset: 250, start: { turnId: 'turn', itemId: 'item-4' } };
  positions.remember('chat', reading);
  await history.select('chat', () => true);
  expect(ids()).toHaveLength(10);
  expect(positions.get('chat')).toEqual({ ...reading, start: { turnId: 'turn', itemId: 'item-29' } });
});

it('returns to the latest page when the saved window has been deleted', async () => {
  positions.remember('chat', { top: 0, offset: 10, start: { turnId: 'turn', itemId: 'removed' } });
  await history.select('chat', () => true);
  expect(positions.get('chat')).toBeUndefined();
  expect(ids()[0]).toBe('item-25');
});

it('opens the newest page, expands without losing messages, and retains the cursor on reselect', async () => {
  await history.select('chat', () => true);
  expect(ids()).toHaveLength(10);
  for (const count of [20, 30, 35]) {
    await history.loadOlder('chat', () => true);
    expect(ids()).toHaveLength(count);
    expect(new Set(ids()).size).toBe(count);
  }
  expect(state.conversations.chat.historyPage?.hasMore).toBe(false);
  await history.select('chat', () => true);
  expect(ids()).toEqual(source.turns![0].items.map(item => item.id));
});

it('shares an in-flight older read and ignores it after switching away and back', async () => {
  await history.select('chat', () => true);
  let finish!: (value: unknown) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  let current = true;
  const first = history.loadOlder('chat', () => current);
  const second = history.loadOlder('chat', () => current);
  expect(first).toBe(second);
  expect(guiApi.request).toHaveBeenCalledTimes(2);
  current = false;
  finish(sliceHistory(source, { start: state.conversations.chat.historyPage?.start, older: true }));
  await first;
  expect(ids()).toHaveLength(10);
  await history.loadOlder('chat', () => true);
  expect(ids()).toHaveLength(20);
});

it('preserves a completed reply received while an older page is loading', async () => {
  await history.select('chat', () => true);
  let finish!: (value: unknown) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const reading = history.loadOlder('chat', () => true);
  state = reduceEvent(state, { method: 'turn/completed', params: { threadId: 'chat',
    turn: { id: 'live', status: 'completed', items: [{ id: 'answer', type: 'agentMessage', text: 'new answer' }] } } });
  finish(sliceHistory(source, { start: state.conversations.chat.historyPage?.start, older: true }));
  await reading;
  expect(ids()).toHaveLength(21);
  expect(ids().at(-1)).toBe('answer');
});

it('keeps visible history after failure and permits retry', async () => {
  await history.select('chat', () => true);
  vi.mocked(guiApi.request).mockRejectedValueOnce(new Error('read failed'));
  await expect(history.loadOlder('chat', () => true)).rejects.toThrow('read failed');
  expect(ids()).toHaveLength(10);
  await history.loadOlder('chat', () => true);
  expect(ids()).toHaveLength(20);
});

it('loads history when joining a running conversation and keeps its live tail', async () => {
  state.conversations.chat = conversation({ ...source, turns: [{ id: 'live', status: 'inProgress',
    items: [{ id: 'answer', type: 'agentMessage', text: 'working' }] }] });
  await history.select('chat', () => true);
  expect(ids()).toHaveLength(11);
  expect(state.conversations.chat.activeTurn).toBe('live');
  expect(state.conversations.chat.historyPage?.hasMore).toBe(true);
});

it('keeps a refreshed final reply and new turn when the older snapshot completes last', async () => {
  await history.select('chat', () => true);
  const stalePage = sliceHistory(source, { start: state.conversations.chat.historyPage?.start, older: true });
  let finish!: (value: unknown) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const reading = history.loadOlder('chat', () => true);
  const refreshed: Thread = { ...source, turns: [
    { ...source.turns![0], items: source.turns![0].items.map(item => item.id === 'item-34'
      ? { ...item, text: 'Final reply after refresh' } : item) },
    { id: 'new-turn', status: 'completed', items: [{ id: 'new-answer', type: 'agentMessage', text: 'New answer' }] },
  ] };
  vi.mocked(guiApi.request).mockResolvedValueOnce(sliceHistory(refreshed,
    { start: state.conversations.chat.historyPage?.start }));
  await history.loadRemote('chat');
  finish(stalePage); await reading;
  expect(ids()).toHaveLength(21);
  expect(new Set(ids()).size).toBe(21);
  expect(state.conversations.chat.turns[0].items.at(-1)?.text).toBe('Final reply after refresh');
  expect(ids().at(-1)).toBe('new-answer');
  expect(state.conversations.chat.historyPage).toEqual(stalePage.page);
});

it('starts a new pagination lifetime immediately after reselecting the same ID', async () => {
  await history.select('chat', () => true);
  const result = sliceHistory(source, { start: state.conversations.chat.historyPage?.start, older: true });
  let finishOld!: (value: unknown) => void;
  let finishNew!: (value: unknown) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve; }));
  let generation = 1;
  const old = history.loadOlder('chat', () => generation === 1);
  generation++;
  await history.select('chat', () => true);
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  const next = history.loadOlder('chat', () => generation === 2);
  expect(next).not.toBe(old);
  finishOld(result); await old;
  expect(ids()).toHaveLength(10);
  expect(history.loadOlder('chat', () => generation === 2)).toBe(next);
  finishNew(result); await next;
  expect(ids()).toHaveLength(20);
});

it.each(['clear', 'cursor', 'identity'] as const)('ignores an older page after %s changes', async change => {
  await history.select('chat', () => true);
  const result = sliceHistory(source, { start: state.conversations.chat.historyPage?.start, older: true });
  let finish!: (value: unknown) => void;
  vi.mocked(guiApi.request).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const reading = history.loadOlder('chat', () => true);
  if (change === 'clear') state = { ...state, conversations: {} };
  if (change === 'cursor') state.conversations.chat = { ...state.conversations.chat,
    historyPage: { start: { turnId: 'replacement', itemId: 'first' }, hasMore: true } };
  if (change === 'identity') result.thread = { ...result.thread, id: 'wrong' };
  const before = state;
  finish(result); await reading;
  expect(state).toBe(before);
});
