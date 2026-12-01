import { expect, it, vi } from 'vitest';
import { historyKey, historyPage, type LoungeHistoryStore } from '../../../../shared/lounge/archive';
import { LoungeHistoryRemovals, conversationRemovalKey, messageRemovalKey, parseHistoryRemovalPage,
  parseHistoryRemovals, retainsHistoryMessage } from '../../../../shared/lounge/historyRemovals';
import { clearConversationHistory, deleteHistoryMessages } from '../../../../shared/lounge/historyRemovalActions';
import { SyncArchive } from '../../../../shared/lounge/syncArchive';
import { HistoryExchange } from '../../../../shared/lounge/syncExchange';
import type { LoungeMessage } from '../../../../shared/lounge/types';
import type { RpcMessage } from '../../../../shared/remote-chat/protocol';

const owner = { id: 'alice', account: 'alice' };
const message = (id: string, conversation = '', time = 1000): LoungeMessage => ({ type: 'message', id, text: id,
  images: [], sender: { id: 'bob', account: 'bob' }, recipient: conversation ? owner : undefined,
  conversation: conversation || undefined, sentAt: new Date(time).toISOString() });
const access = { generations: async (peers: string[]) => Object.fromEntries(peers.map(peer => [peer, 0])) };

function device(initial: LoungeMessage[] = []) {
  const rows = new Map(initial.map(row => [historyKey(row), row]));
  const entries: Record<string, number> = {};
  const changed = vi.fn();
  const store: LoungeHistoryStore = {
    get: async key => rows.get(key),
    save: async row => { if (retainsHistoryMessage(entries, row)) rows.set(historyKey(row), row); },
    page: async query => historyPage([...rows.values()].sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt))
      .filter(row => (query.conversation === undefined || (row.conversation ?? '') === query.conversation)
        && (!query.before || Date.parse(row.sentAt) < query.before.time)), query),
    removals: { load: async () => ({ ...entries }), apply: async incoming => {
      for (const [key, time] of Object.entries(incoming)) entries[key] = Math.max(time, entries[key] ?? 0);
      for (const [key, row] of rows) if (!retainsHistoryMessage(entries, row)) rows.delete(key);
    } },
  };
  const removals = new LoungeHistoryRemovals({ store, flush: async () => {}, lifecycle: () => 0, removed: changed });
  const archive = new SyncArchive({ owner: owner.id, store, flush: removals.flush, current: () => true,
    restored: () => {}, accept: removals.accepts, removals });
  return { rows, entries, removals, archive, store, changed };
}

function link(first: ReturnType<typeof device>, second: ReturnType<typeof device>) {
  const failed = vi.fn();
  let left: HistoryExchange; let right: HistoryExchange;
  const send = (peer: () => HistoryExchange) => async (frame: RpcMessage) => { peer().receive(structuredClone(frame)); };
  left = new HistoryExchange({ archive: first.archive, access, send: send(() => right), failed });
  right = new HistoryExchange({ archive: second.archive, access, send: send(() => left), failed });
  first.changed.mockImplementation(() => left.changedHere());
  second.changed.mockImplementation(() => right.changedHere());
  left.start(); right.start();
  return { left, right, failed, close: () => { left.close(); right.close(); } };
}

it('validates marker targets, timestamps and bounded pages', () => {
  expect(() => parseHistoryRemovals({ malformed: 1 })).toThrow();
  expect(() => parseHistoryRemovals({ [conversationRemovalKey('')]: NaN })).toThrow();
  expect(() => parseHistoryRemovals({ [messageRemovalKey('not-json')]: 1 })).toThrow();
  expect(() => parseHistoryRemovalPage({ entries: { [conversationRemovalKey('')]: 1 }, next: 'other' })).toThrow();
  expect(() => parseHistoryRemovalPage({ entries: Object.fromEntries(Array.from({ length: 26 }, (_, index) =>
    [messageRemovalKey(historyKey(message(String(index)))), 1])) })).toThrow();
});

it('clears only the requested conversation, including clock-ahead messages, and keeps later records', async () => {
  const future = Date.now() + 60_000;
  const source = device([message('old'), message('ahead', '', future), message('private', 'bob')]);
  await clearConversationHistory({ removals: source.removals, search: source.store.page, find: source.store.get! }, '');
  expect([...source.rows.values()].map(row => row.id)).toEqual(['private']);
  expect(source.removals.cutoff('')).toBe(future);
  await source.store.save(message('new', '', future + 1));
  await source.store.save(message('old'));
  expect([...source.rows.values()].map(row => row.id)).toEqual(['private', 'new']);
  const restarted = new LoungeHistoryRemovals({ store: source.store, flush: async () => {}, lifecycle: () => 0,
    removed: () => {} });
  await restarted.restore(() => true);
  expect(restarted.accepts(message('old'))).toBe(false);
});

it('selectively deletes matching records, rejects cross-conversation selection, and survives stale replay', async () => {
  const source = device([message('remove'), message('keep'), message('private', 'bob')]);
  await deleteHistoryMessages({ removals: source.removals, search: source.store.page, find: source.store.get! },
    { conversation: '', keys: [historyKey(message('remove')), historyKey(message('private')), 'missing'] });
  expect([...source.rows.values()].map(row => row.id)).toEqual(['keep', 'private']);
  await source.store.save(message('remove', '', Date.now()));
  expect(source.rows.has(historyKey(message('remove')))).toBe(false);
});

it('preserves records and does not announce a deletion when persistence fails, then permits retry', async () => {
  const source = device([message('keep')]);
  const apply = source.store.removals!.apply;
  source.store.removals!.apply = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockImplementation(apply);
  const entries = { [messageRemovalKey(historyKey(message('keep')))]: 2000 };
  await expect(source.removals.apply(entries)).rejects.toThrow('disk full');
  expect(source.rows.size).toBe(1);
  expect(source.removals.accepts(message('keep'))).toBe(true);
  expect(source.changed).not.toHaveBeenCalled();
  await source.removals.apply(entries);
  expect(source.rows.size).toBe(0);
});

it('synchronizes live selective deletion and group clearing before stale records can return', async () => {
  const records = [message('selected'), message('keep'), message('private', 'bob')];
  const source = device(records), target = device(records), offline = device(records);
  let connection = link(source, target);
  try {
    await source.removals.apply({ [messageRemovalKey(historyKey(records[0]))]: 2000 });
    await vi.waitFor(() => expect(target.rows.has(historyKey(records[0]))).toBe(false));
    await target.removals.apply({ [conversationRemovalKey('')]: 3000 });
    await vi.waitFor(() => expect(source.rows.size).toBe(1));
    expect(source.rows.has(historyKey(records[2]))).toBe(true);
    expect(connection.failed).not.toHaveBeenCalled();
  } finally { connection.close(); }
  connection = link(source, offline);
  try {
    await vi.waitFor(() => expect(offline.rows.size).toBe(1));
    await source.store.save(message('fresh', '', 3001)); connection.left.changedHere(historyKey(message('fresh')));
    await vi.waitFor(() => expect(offline.rows.has(historyKey(message('fresh')))).toBe(true));
    expect(connection.failed).not.toHaveBeenCalled();
  } finally { connection.close(); }
});

it('exchanges all pages of selected-message markers even with an empty archive', async () => {
  const source = device(), target = device();
  await source.removals.apply(Object.fromEntries(Array.from({ length: 61 }, (_, index) =>
    [messageRemovalKey(historyKey(message(String(index)))), 1000])));
  const connection = link(source, target);
  try {
    await vi.waitFor(() => expect(Object.keys(target.entries)).toHaveLength(61));
    expect(connection.failed).not.toHaveBeenCalled();
  } finally { connection.close(); }
});
