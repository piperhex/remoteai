import { afterEach, expect, it, vi } from 'vitest';
import { createMailboxClient } from '../../../../shared/mailbox/client';
import { InboxUnread, type InboxStatus } from '../../../../shared/mailbox/inboxUnread';
import { MailRefreshInterval } from '../../../../shared/mailbox/refreshInterval';
import { MailboxStore } from '../../../../shared/mailbox/store';
import { MailboxSession } from '../../../../shared/mailbox/useMailboxSession';

afterEach(() => { vi.useRealTimers(); });

it('saves the server interval without scheduling client reads and ignores an older response', async () => {
  vi.useFakeTimers();
  let finish!: (status: InboxStatus) => void;
  const load = vi.fn(() => new Promise<InboxStatus>(resolve => { finish = resolve; }));
  const unread = new InboxUnread(load, async refreshSeconds => ({ refreshSeconds }));
  const unsubscribe = unread.subscribe(() => {});
  const pending = unread.refresh();
  await unread.interval.save(23);
  finish({ counts: {}, refreshSeconds: 10 });
  await pending;
  expect(unread.interval.snapshot()).toBe(23);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(load).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
  unsubscribe();
});

it('keeps the pushed status when a pre-push read completes late', async () => {
  let finish!: (status: InboxStatus) => void;
  const unread = new InboxUnread(() => new Promise(resolve => { finish = resolve; }));
  unread.subscribe(() => {});
  const pending = unread.refresh();
  unread.receive({ counts: { a: 4 }, versions: { a: '7.23.22.4' }, refreshSeconds: 35 });
  finish({ counts: { a: 1 }, versions: { a: '7.21.20.1' }, refreshSeconds: 10 });
  await pending;
  expect(unread.snapshot()).toBe(4);
  expect(unread.interval.snapshot()).toBe(35);
  expect(unread.cursor('a')).toBe('7.23');
  unread.receive({ counts: { a: null } });
  expect(unread.snapshot()).toBe(4);
});

it('retains the working interval when saving fails or the input is out of range', async () => {
  const persist = vi.fn(async () => { throw Error('offline'); });
  const interval = new MailRefreshInterval(persist);
  for (const seconds of [0, 4, 5.5, 3601]) await expect(interval.save(seconds)).rejects.toThrow();
  expect(persist).not.toHaveBeenCalled();
  await expect(interval.save(60)).rejects.toThrow('offline');
  expect(interval.snapshot()).toBe(10);
});

it('updates the visible inbox at the same unread count and skips unchanged and unrelated inboxes', async () => {
  const versions = { a: '1.2', b: '2.5' };
  const client = createMailboxClient(vi.fn(), async () => ({ counts: { a: 1, b: 1 }, versions: { ...versions } }));
  const messages = vi.fn(async () => ({ messages: [], next: '' }));
  Object.assign(client, {
    providers: async () => ({ providers: ['gmail'], providerMethods: {}, features: {} }),
    accounts: async () => [{ id: 'a', provider: 'gmail', email: 'a@example.test' }],
    folders: async () => [{ id: 'INBOX', name: 'Inbox' }], messages,
  });
  const session = new MailboxSession(client);
  let wake!: () => void;
  const stop = session.start({ isVisible: () => true, subscribe: cb => { wake = cb; return () => {}; } });
  const leave = session.enter(async () => {});
  try {
    await vi.waitFor(() => expect(session.store.snapshot().busy).toBe(false));
    await client.inboxUnread.refresh();
    expect(messages).toHaveBeenCalledOnce();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_001);
    wake();
    await vi.waitFor(() => expect(session.store.snapshot().busy).toBe(false));
    clock.mockRestore();
    messages.mockClear();
    versions.b = '2.6';
    await client.inboxUnread.refresh();
    expect(messages).not.toHaveBeenCalled();
    versions.a = '1.3';
    await client.inboxUnread.refresh();
    await vi.waitFor(() => expect(messages).toHaveBeenCalledOnce());
    await client.inboxUnread.refresh();
    expect(messages).toHaveBeenCalledOnce();
  } finally { leave(); stop(); }
});

it('does not repeat a new search on a timer or delay an explicit refresh', async () => {
  vi.useFakeTimers();
  const client = createMailboxClient(vi.fn());
  const messages = vi.fn(async (_id: string, _folder: string, before: string, options?: { query?: string }) => {
    if (!options?.query) return { messages: [], next: '' };
    if (!before) return { messages: [], next: '9' };
    return { messages: [{ id: '1.9', date: '', from: '', subject: 'found', unread: true }], next: '', total: 1 };
  });
  Object.assign(client, {
    providers: async () => ({ providers: ['qq'], providerMethods: {}, features: { search: true } }),
    accounts: async () => [{ id: 'a', provider: 'qq', email: 'a@example.test' }],
    folders: async () => [{ id: 'INBOX', name: 'Inbox' }], messages,
  });
  const session = new MailboxSession(client);
  const stop = session.start({ isVisible: () => true, subscribe: () => () => {} });
  const leave = session.enter(vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(9_900);
    messages.mockClear();
    await session.store.search('found');
    await session.store.more();
    expect(session.store.snapshot().messages).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(messages.mock.calls.map(call => call[2])).toEqual(['', '9']);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(messages).toHaveBeenCalledTimes(2);
    await session.store.refresh();
    expect(messages).toHaveBeenCalledTimes(3);
  } finally { leave(); stop(); }
});

function backgroundMailbox(versions?: Record<string, string>, firstPage?: Promise<void>) {
  const client = createMailboxClient(vi.fn(), async () => ({ counts: { a: 1 }, versions: versions && { ...versions } }));
  const messages = vi.fn(async () => { await firstPage; return { messages: [], next: '' }; });
  const folders = vi.fn(async () => [{ id: 'INBOX', name: 'Inbox' }]);
  const accounts = vi.fn(async () => [{ id: 'a', provider: 'gmail', email: 'a@example.test' }]);
  Object.assign(client, {
    providers: async () => ({ providers: ['gmail'], providerMethods: {}, features: {} }), accounts, folders, messages,
  });
  const session = new MailboxSession(client);
  const stop = session.start({ isVisible: () => true, subscribe: () => () => {} });
  return { client, session, stop, messages, folders, accounts };
}

it('coalesces unread changes during the initial page into one follow-up without waiting for another interval', async () => {
  const versions = { a: '1.1' };
  let finish!: () => void;
  const firstPage = new Promise<void>(resolve => { finish = resolve; });
  const { client, stop, messages, folders } = backgroundMailbox(versions, firstPage);
  try {
    await vi.waitFor(() => expect(messages).toHaveBeenCalledOnce());
    await client.inboxUnread.refresh();
    versions.a = '1.2';
    await client.inboxUnread.refresh();
    versions.a = '1.3';
    await client.inboxUnread.refresh();
    expect(messages).toHaveBeenCalledOnce();
    finish();
    await vi.waitFor(() => expect(messages).toHaveBeenCalledTimes(2));
    expect(folders).toHaveBeenCalledOnce();
  } finally { finish(); stop(); }
});

it('updates a hidden inbox only on changed push versions, with no reconciliation timer', async () => {
  vi.useFakeTimers();
  const versions = { a: '1.2.1.1' };
  const { client, stop, messages, folders, accounts } = backgroundMailbox(versions);
  try {
    await vi.advanceTimersByTimeAsync(1);
    await client.inboxUnread.refresh();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(messages).toHaveBeenCalledOnce();
    expect(folders).toHaveBeenCalledOnce();
    versions.a = '1.3.1.1';
    await client.inboxUnread.refresh();
    await vi.advanceTimersByTimeAsync(1);
    expect(messages).toHaveBeenCalledTimes(2);
    expect(folders).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(270_000);
    expect(messages).toHaveBeenCalledTimes(2);
    expect(accounts).toHaveBeenCalledOnce();
    stop();
    await vi.advanceTimersByTimeAsync(360_000);
    expect(messages).toHaveBeenCalledTimes(2);
  } finally { stop(); }
});

it('only refreshes a legacy inbox on explicit entry after it becomes stale', async () => {
  vi.useFakeTimers();
  const { client, session, stop, messages } = backgroundMailbox();
  try {
    await vi.advanceTimersByTimeAsync(1);
    await client.inboxUnread.refresh();
    await vi.advanceTimersByTimeAsync(50_000);
    expect(messages).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(messages).toHaveBeenCalledOnce();
    const leave = session.enter(async () => {});
    await vi.advanceTimersByTimeAsync(1);
    expect(messages).toHaveBeenCalledTimes(2);
    leave();
  } finally { stop(); }
});

it('checks a legacy inbox head on schedule and reuses a recently verified opaque page until stale', async () => {
  vi.useFakeTimers();
  const client = createMailboxClient(vi.fn());
  const rows = Array.from({ length: 28 }, (_, index) => ({
    id: '1.' + (28 - index), date: '', unread: true, subject: String(index), from: '',
  }));
  const messages = vi.fn(async (_id: string, _folder: string, cursor: string) => {
    const offset = Number(cursor);
    const next = offset + 9 < rows.length ? String(offset + 9) : '';
    return { messages: rows.slice(offset, offset + 9), total: rows.length, next };
  });
  Object.assign(client, {
    providers: async () => ({ providers: ['gmail'], providerMethods: {}, features: {} }),
    accounts: async () => [{ id: 'a', provider: 'gmail', email: 'a@example.test' }],
    folders: async () => [{ id: 'INBOX', name: 'Inbox' }], messages,
  });
  const store = new MailboxStore(client, vi.fn());
  await store.refresh();
  await store.more();
  store.setVisibleRange(0, 8);
  await vi.advanceTimersByTimeAsync(10_000);
  await store.poll();
  await store.more();
  expect(messages.mock.calls.map(call => call[2])).toEqual(['', '9', '', '18']);
  expect(store.snapshot().messages).toHaveLength(27);
  await vi.advanceTimersByTimeAsync(50_000);
  await store.poll();
  await vi.advanceTimersByTimeAsync(1);
  expect(messages.mock.calls.slice(4).map(call => call[2])).toEqual(['', '9']);
  store.dispose();
});

it('checks only a failed account while the other accounts in the combined inbox are unchanged', async () => {
  vi.useFakeTimers();
  const versions = { a: '1.1', b: '1.2' };
  const client = createMailboxClient(vi.fn(), async () => ({ versions, counts: { a: 0, b: 0 } }));
  let failed = true;
  const messages = vi.fn(async (account: string) => {
    if (failed && account === 'b') throw Error('client.mail.unavailable');
    return { messages: [], next: '' };
  });
  Object.assign(client, {
    providers: async () => ({ providers: ['gmail'], providerMethods: {}, features: {} }),
    accounts: async () => ['a', 'b'].map(id => ({ id, provider: 'gmail', email: id + '@example.test' })),
    folders: async () => [{ id: 'INBOX', name: 'Inbox' }], messages,
  });
  const session = new MailboxSession(client);
  const stop = session.start({ isVisible: () => true, subscribe: () => () => {} });
  const leave = session.enter(vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(1);
    await client.inboxUnread.refresh();
    await session.store.selectAllInboxes();
    expect(session.store.snapshot().partialAccountIds).toEqual(['b']);
    messages.mockClear();
    failed = false;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(messages).not.toHaveBeenCalled();
    client.inboxUnread.receive({ versions, counts: { a: 0, b: 0 } });
    await vi.advanceTimersByTimeAsync(1);
    expect(messages.mock.calls.map(call => call[0])).toEqual(['b']);
    expect(session.store.snapshot().partialAccountIds).toEqual([]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(messages).toHaveBeenCalledOnce();
  } finally { leave(); stop(); }
});
