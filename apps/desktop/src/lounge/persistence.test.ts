// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { LoungeController } from '../../../../shared/lounge/controller';
import { historyKey, historyPage, type LoungeHistoryStore } from '../../../../shared/lounge/archive';
import { retainsHistoryMessage } from '../../../../shared/lounge/historyRemovals';
import { LoungeGroupHistory } from '../../../../shared/lounge/groupHistory';
import type { LoungeMessage } from '../../../../shared/lounge/types';

class Socket {
  static instances: Socket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose = null;
  onerror = null;
  close() {}
  constructor() { Socket.instances.push(this); }
  frame(frame: unknown) { this.onmessage?.({ data: JSON.stringify(frame) }); }
}
const message = (id: string): LoungeMessage => ({ type: 'message', id, text: `message ${id}`, images: [],
  sender: { id: 'bob', account: 'bob' }, sentAt: new Date().toISOString() });
const controllers: LoungeController[] = [];
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
function start(history: LoungeHistoryStore, offline = false) {
  vi.stubGlobal('WebSocket', Socket);
  const controller = new LoungeController({ baseUrl: 'https://cloud.test', history,
    authorize: async () => { if (offline) throw new Error('offline'); return { ticket: 'ticket' }; } });
  controllers.push(controller); controller.start(); return controller;
}
afterEach(() => { controllers.splice(0).forEach(value => value.stop()); vi.unstubAllGlobals(); Socket.instances = []; });

async function connected(history: LoungeHistoryStore) {
  const controller = start(history); await settle();
  const socket = Socket.instances.at(-1)!;
  socket.frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' } });
  return { controller, socket };
}

function sharedArchive() {
  const rows = new Map<string, LoungeMessage>(), markers: Record<string, number> = {};
  const listeners = new Set<() => void>();
  const store: LoungeHistoryStore = {
    save: async value => { rows.set(historyKey(value), value); },
    saveGroup: async values => {
      const accepted = values.filter(value => retainsHistoryMessage(markers, value));
      for (const value of accepted) if (!rows.has(historyKey(value))) rows.set(historyKey(value), value);
      return accepted.map(value => rows.get(historyKey(value))!);
    },
    page: async query => historyPage([...rows.values()].reverse().filter(row => row.text.includes(query.query)), query),
    get: async key => rows.get(key),
    removals: {
      load: async () => ({ ...markers }),
      subscribe: listener => { listeners.add(listener); return () => listeners.delete(listener); },
      apply: async entries => {
        Object.assign(markers, entries);
        for (const [key, row] of rows) if (!retainsHistoryMessage(markers, row)) rows.delete(key);
        listeners.forEach(listener => listener());
      },
    },
  };
  return { store, rows, listeners };
}

it('publishes a slow burst only after each commit, then restores and searches it across restarts', async () => {
  const { store, rows } = sharedArchive();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const save = store.saveGroup!;
  const batches = vi.fn<typeof save>(async (...args) => { await gate; return save(...args); });
  const { controller, socket } = await connected({ ...store, saveGroup: batches });
  const values = Array.from({ length: 100 }, (_, index) => ({ ...message(String(index)),
    sentAt: new Date(1000 + index).toISOString() }));
  socket.frame(values[0]); await settle();
  for (const value of values) socket.frame(value);
  expect(batches).toHaveBeenCalledOnce();
  expect((await controller.searchHistory({ query: '' }, { committedOnly: true })).messages).toEqual([]);
  expect(controller.snapshot()).toMatchObject({ messages: [], unread: 0 });
  const visibleCounts: number[] = [];
  controller.subscribe(() => {
    const count = controller.snapshot().messages.length;
    expect(count).toBeLessThanOrEqual(rows.size);
    if (count !== visibleCounts.at(-1)) visibleCounts.push(count);
  });
  release();
  const page = await controller.searchHistory({ query: 'message', limit: 100 });
  expect(page.messages).toHaveLength(100);
  expect(visibleCounts).toEqual([1, 65, 100]);
  expect(controller.snapshot()).toMatchObject({ messages: values, unread: 100 });
  expect(batches.mock.calls.flatMap(([batch]) => batch.map(historyKey))).toEqual(values.map(historyKey));
  controller.stop();
  for (let round = 0; round < 3; round++) {
    const restarted = start(store, true); await settle();
    expect(restarted.snapshot()).toMatchObject({ messages: values, unread: 0 });
    expect((await restarted.searchHistory({ query: 'message 99' })).messages).toEqual([values[99]]);
    restarted.stop();
  }
});

it('counts the same broadcast once in each open controller and respects shared deletion and clear', async () => {
  const { store, rows, listeners } = sharedArchive();
  const a = await connected(store), b = await connected(store);
  const first = { ...message('one'), sentAt: new Date(Date.now() - 1000).toISOString() };
  async function broadcast(value: LoungeMessage) {
    for (const tab of [a, b]) { tab.socket.frame(value); tab.socket.frame(value); }
    await Promise.all([a, b].map(tab => tab.controller.searchHistory({ query: '' })));
  }
  await broadcast(first);
  await broadcast({ ...first, text: 'different duplicate' });
  expect(rows.size).toBe(1);
  for (const tab of [a, b]) expect(tab.controller.snapshot()).toMatchObject({ messages: [first], unread: 1 });
  const second = { ...first, sender: { id: 'carol', account: 'carol' } };
  await broadcast(second);
  expect(rows.size).toBe(2);
  await a.controller.deleteHistory({ conversation: '', keys: [historyKey(first)] });
  await broadcast(first);
  for (const tab of [a, b]) expect(tab.controller.snapshot()).toMatchObject({ messages: [second], unread: 1 });
  await b.controller.clearHistory('');
  await broadcast(second);
  for (const tab of [a, b]) {
    expect(tab.controller.snapshot()).toMatchObject({ messages: [], unread: 0 });
    tab.controller.stop();
  }
  expect(rows.size).toBe(0);
  expect(listeners.size).toBe(0);
  const reopened = await connected(store);
  reopened.socket.frame(first); reopened.socket.frame(second); await settle();
  expect(reopened.controller.snapshot()).toMatchObject({ messages: [], unread: 0 });
});

it('recovers older failed broadcasts in order and forgets failures cleared from another tab', async () => {
  const { store, rows } = sharedArchive();
  const save = vi.fn(store.saveGroup!).mockRejectedValueOnce(new Error('quota'));
  const a = await connected({ ...store, saveGroup: save }), b = await connected(store);
  const old = { ...message('old'), sentAt: new Date(Date.now() - 3000).toISOString() };
  const next = { ...message('next'), sentAt: new Date(Date.now() - 2000).toISOString() };
  a.socket.frame(old);
  await a.controller.searchHistory({ query: '' });
  b.socket.frame(old);
  a.socket.frame(next);
  await Promise.all([a, b].map(tab => tab.controller.searchHistory({ query: '' })));
  expect(a.controller.snapshot()).toMatchObject({ messages: [next], unread: 1, historyError: true });
  await a.controller.retryHistory();
  expect(a.controller.snapshot()).toMatchObject({ messages: [old, next], unread: 2, historyError: false });
  expect(rows.size).toBe(2);

  const failed = { ...message('failed'), sentAt: new Date(Date.now() - 1000).toISOString() };
  save.mockClear().mockRejectedValueOnce(new Error('quota'));
  a.socket.frame(failed);
  await a.controller.searchHistory({ query: '' });
  await b.controller.clearHistory('');
  await a.controller.retryHistory();
  a.socket.frame(failed);
  await a.controller.searchHistory({ query: '' });
  expect(save).toHaveBeenCalledOnce();
  expect(a.controller.snapshot()).toMatchObject({ messages: [], unread: 0, historyError: false });
  expect(rows.size).toBe(0);
});

it('bounds prolonged write failures and keeps the retry busy and warning states until recovery', async () => {
  const { store, rows } = sharedArchive();
  const save = store.saveGroup!;
  const blocked = vi.fn<typeof save>(async () => {
    throw new Error('quota');
  });
  const { controller, socket } = await connected({ ...store, saveGroup: blocked });
  for (let i = 0; i < 600; i++) socket.frame(message(String(i)));
  await controller.searchHistory({ query: '' });
  expect(controller.snapshot()).toMatchObject({ messages: [], unread: 0, historyError: true });
  await controller.retryHistory();
  expect(controller.snapshot()).toMatchObject({ messages: [], unread: 0, historyError: true, historyRetrying: false });
  let release!: () => void;
  const pause = new Promise<void>(resolve => { release = resolve; });
  blocked.mockClear().mockImplementation(async (...args) => { await pause; return save(...args); });
  const pending = controller.retryHistory(); await controller.retryHistory(); await settle();
  expect(blocked).toHaveBeenCalledOnce();
  expect(controller.snapshot()).toMatchObject({ messages: [], unread: 0, historyError: true, historyRetrying: true });
  release(); await pending;
  expect(rows.size).toBe(512);
  expect([...rows.values()].map(row => row.id)).toEqual(Array.from({ length: 512 }, (_, i) => String(i + 88)));
  expect(controller.snapshot()).toMatchObject({ unread: 512, historyError: false, historyRetrying: false });
});

it('also bounds image-heavy failed batches by bytes and evicts the oldest first', async () => {
  const tasks: Array<() => Promise<LoungeMessage[]>> = [];
  const store = sharedArchive().store;
  const save = store.saveGroup!;
  store.saveGroup = async () => { throw new Error('quota'); };
  const queue = new LoungeGroupHistory(store, task => tasks.push(task));
  const image = 'data:image/png;base64,' + 'A'.repeat(1024 * 1024);
  const values = ['1', '2', '3', '4'].map(id => ({ ...message(id), images: [image, image, image] }));
  values.forEach(value => queue.add(value));
  for (const task of tasks.splice(0)) await expect(task()).rejects.toThrow('quota');
  // Four 6 MiB (UTF-16) image messages plus their metadata exceed the 24 MiB retry budget.
  expect(queue.failedMessage(historyKey(values[0]))).toBeUndefined();
  store.saveGroup = save;
  queue.retry(() => true);
  expect(tasks).toHaveLength(1);
  expect((await tasks[0]()).map(row => row.id)).toEqual(['2', '3', '4']);
});

it('forgets clock-ahead failures when cleared and does not publish a late commit after logout', async () => {
  const { store } = sharedArchive();
  const save = vi.fn(store.saveGroup!).mockRejectedValueOnce(new Error('quota'));
  const { controller, socket } = await connected({ ...store, saveGroup: save });
  const ahead = Date.now() + 1000;
  const failed = { ...message('failed'), sentAt: new Date(ahead).toISOString() };
  socket.frame(failed); await controller.clearHistory('');
  await controller.retryHistory(); socket.frame(failed);
  socket.frame({ ...failed, sentAt: new Date(ahead + 1000).toISOString() });
  await settle();
  expect(save).toHaveBeenCalledOnce();
  expect(controller.snapshot().messages).toEqual([]);
  let finish!: () => void;
  save.mockImplementationOnce(values => new Promise(resolve => { finish = () => resolve([...values]); }));
  socket.frame({ ...message('pending'), sentAt: new Date(ahead + 1000).toISOString() }); await settle();
  controller.stop(); finish(); await settle();
  expect(controller.snapshot()).toMatchObject({ messages: [], unread: 0, historyError: false });
});

it('archives receipt once, restores while offline without unread, and keeps history on logout', async () => {
  const rows: LoungeMessage[] = [];
  const store = { save: vi.fn(async (value: LoungeMessage) => { rows.push(value); }),
    page: vi.fn(async () => historyPage([...rows].reverse(), { query: '' })) };
  const first = start(store); await settle();
  const socket = Socket.instances[0];
  socket.frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' } });
  const received = message('one'); socket.frame(received); socket.frame(received);
  expect(first.snapshot()).toMatchObject({ unread: 0, messages: [] });
  await first.searchHistory({ query: '' }); expect(store.save).toHaveBeenCalledTimes(1);
  expect(first.snapshot()).toMatchObject({ unread: 1, messages: [received] });
  first.stop(); expect(first.snapshot().messages).toEqual([]);
  const reopened = start(store, true); await settle();
  expect(reopened.snapshot().messages).toEqual([received]);
  expect(reopened.snapshot().unread).toBe(0);
  expect(reopened.snapshot().status).toBe('connecting');
});

it('merges an asynchronous restore with live arrivals and ignores results after account disposal', async () => {
  let restore: (value: { messages: LoungeMessage[] }) => void = () => {};
  const store = { save: vi.fn(async () => {}), page: () => new Promise<{ messages: LoungeMessage[] }>(resolve => {
    restore = resolve;
  }) };
  const controller = start(store); await settle();
  Socket.instances[0].frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' } });
  const live = message('live'); Socket.instances[0].frame(live);
  restore({ messages: [message('old')] }); await settle();
  expect(controller.snapshot().messages.map(item => item.id)).toEqual(expect.arrayContaining(['live', 'old']));
  expect(controller.snapshot().unread).toBe(1);
  controller.stop(); controller.start(); await settle(); controller.stop();
  restore({ messages: [message('private')] }); await settle();
  expect(controller.snapshot().messages).toEqual([]);
  expect(controller.snapshot().unread).toBe(0);
});

it('reports failed persistence, retries received content, and clears the warning only after success', async () => {
  const store = { save: vi.fn(async () => {}), page: vi.fn(async () => ({ messages: [] as LoungeMessage[] })) };
  const controller = start(store); await settle();
  Socket.instances[0].frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' } });
  store.save.mockRejectedValueOnce(new Error('disk full'));
  Socket.instances[0].frame(message('failed')); await settle();
  expect(controller.snapshot()).toMatchObject({ historyError: true, unread: 0, messages: [] });
  store.page.mockRejectedValueOnce(new Error('disk full'));
  await controller.retryHistory(); expect(controller.snapshot().historyError).toBe(true);
  expect(controller.snapshot()).toMatchObject({ unread: 1, messages: [{ id: 'failed' }] });
  await controller.retryHistory(); expect(controller.snapshot().historyError).toBe(false);
  expect(store.save).toHaveBeenCalledTimes(2);
});

it('paginates the memory fallback without repeating equal-timestamp messages', async () => {
  const rows = ['a', 'b', 'c'].map(message);
  // Exercise the fallback via received messages, without a persistence adapter.
  const live = new LoungeController({ baseUrl: 'https://cloud.test', authorize: async () => ({ ticket: 'ticket' }) });
  vi.stubGlobal('WebSocket', Socket); controllers.push(live); live.start(); await settle();
  Socket.instances[0].frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' } });
  rows.forEach(value => Socket.instances[0].frame(value));
  const first = await live.searchHistory({ query: '', limit: 2 });
  const second = await live.searchHistory({ query: '', limit: 2, before: first.next });
  expect(first.messages).toHaveLength(2); expect(second.messages).toHaveLength(1);
  expect(new Set([...first.messages, ...second.messages].map(value => value.id)).size).toBe(3);
  expect(second.next).toBeUndefined();
});

it('resolves quote identities from local history without crossing conversations or senders', async () => {
  const original = message('shared-id');
  const privateMessage = { ...message('private-id'), conversation: 'carol' };
  const rows = [original, privateMessage];
  const store = { save: async () => {}, page: async () => ({ messages: [] }),
    get: vi.fn(async (key: string) => rows.find(value => historyKey(value) === key)) };
  const controller = start(store, true); await settle();
  expect(await controller.lookupMessage({ id: original.id, senderId: 'bob' })).toEqual(original);
  expect(await controller.lookupMessage({ id: original.id, senderId: 'carol' })).toBeUndefined();
  expect(await controller.lookupMessage({ id: privateMessage.id, senderId: 'bob' })).toBeUndefined();
  expect(await controller.lookupMessage({ id: privateMessage.id, senderId: 'bob' }, 'carol')).toEqual(privateMessage);
  expect(await controller.lookupMessage({ id: 'missing', senderId: 'bob' })).toBeUndefined();
});

it('still locates live originals when their archive is unavailable', async () => {
  const store = { save: async () => { throw new Error('disk full'); }, page: async () => ({ messages: [] }),
    get: vi.fn(async () => { throw new Error('unavailable'); }) };
  const controller = start(store); await settle();
  Socket.instances[0].frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' } });
  const original = message('live-original'); Socket.instances[0].frame(original); await settle();
  expect(await controller.lookupMessage({ id: original.id, senderId: 'bob' })).toMatchObject(original);
  expect(store.get).not.toHaveBeenCalled();
});

it('navigates persisted originals without waiting for unrelated incoming writes', async () => {
  const original = message('old-original');
  let release: () => void = () => {};
  const store = { save: () => new Promise<void>(resolve => { release = resolve; }),
    page: vi.fn(async () => ({ messages: [] as LoungeMessage[] })), get: async () => original };
  const controller = start(store); await settle();
  Socket.instances[0].frame({ type: 'ready', user: { id: 'alice', account: 'alice@example.test' } });
  Socket.instances[0].frame(message('incoming')); await settle();
  expect(await controller.lookupMessage({ id: original.id, senderId: 'bob' })).toEqual(original);
  await controller.searchHistory({ query: '', before: { key: historyKey(original), time: 1 } },
    { committedOnly: true });
  expect(store.page).toHaveBeenLastCalledWith(expect.objectContaining({ before: { key: historyKey(original), time: 1 } }));
  release(); await settle();
});
