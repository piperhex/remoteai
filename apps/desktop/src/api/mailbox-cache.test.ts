import { describe, expect, it, vi } from 'vitest';
import { MailboxCache, type MailboxCacheStorage } from '../../../../shared/mailbox/cache';
import { createMailboxClient, type MailAccount, type MailSummary } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';
import { MailboxSession } from '../../../../shared/mailbox/useMailboxSession';

const accounts: MailAccount[] = [{ id: 'a', provider: 'qq', email: 'a@example.test' },
  { id: 'b', provider: 'gmail', email: 'b@example.test' }];
const rows = (count: number, offset = 0): MailSummary[] => Array.from({ length: count }, (_, n) => ({
  id: '5.' + (100 - n - offset), unread: true, subject: 'Message ' + (n + offset), from: 'example@example.test',
  date: new Date(2026, 0, 1, 0, -n - offset).toISOString(),
}));
function disk() {
  let snapshot: string | null = null;
  const bodies = new Map<string, string>();
  const storage: MailboxCacheStorage = {
    read: async () => snapshot, write: async value => { snapshot = value; },
    readDetail: async key => bodies.get(key) ?? null,
    writeDetail: async (key, value) => { bodies.set(key, value); },
    clearDetails: async prefix => { for (const key of bodies.keys()) if (key.startsWith(prefix)) bodies.delete(key); },
  };
  return { storage, bodies };
}
function session(storage: MailboxCacheStorage) {
  const client = createMailboxClient(vi.fn());
  const providers = vi.spyOn(client, 'providers').mockResolvedValue({
    features: { search: true, richText: true }, providers: ['qq'], providerMethods: { qq: ['appPassword'] },
  });
  vi.spyOn(client, 'accounts').mockResolvedValue(accounts);
  vi.spyOn(client, 'folders').mockResolvedValue([{ id: 'INBOX', name: 'Inbox' }]);
  const messages = vi.spyOn(client, 'messages').mockImplementation(async (_id, _folder, before, options) => {
    if (typeof options === 'object' && options.query) return { messages: rows(1), total: 1, next: '' };
    return before ? { messages: rows(8, 30), total: 38, next: '' } : { messages: rows(30), total: 38, next: 'more' };
  });
  const detail = vi.spyOn(client, 'message').mockResolvedValue({
    ...rows(1)[0], unread: false, replyTo: '', body: 'Private body', html: '<b>Private body</b>',
  });
  return { client, providers, messages, detail, store: new MailboxStore(client, vi.fn(), storage) };
}
function offlineSession(mail: ReturnType<typeof session>) {
  const error = Error('client.mail.unavailable');
  mail.providers.mockRejectedValue(error);
  vi.mocked(mail.client.accounts).mockRejectedValue(error);
  vi.mocked(mail.client.folders).mockRejectedValue(error);
  mail.messages.mockRejectedValue(error);
}
describe('device mailbox cache', () => {
  it('combines refreshed recipients with a previously opened body without downloading it again', async () => {
    const { storage } = disk();
    const previous = session(storage);
    await previous.store.refresh();
    await previous.store.openMessage(previous.store.snapshot().messages[0]);
    previous.store.dispose();
    const mail = session(storage);
    const to = [{ name: 'Jane', email: 'jane@example.test' }];
    const cc = [{ name: '', email: 'team@example.test' }];
    mail.providers.mockResolvedValue({ features: { search: true, richText: true, messageRecipients: true },
      providers: ['qq'], providerMethods: { qq: ['appPassword'] } });
    mail.messages.mockResolvedValue({ messages: [{ ...rows(1)[0], to, cc, unread: false }], next: '', total: 1 });
    await mail.store.refresh();
    expect(await mail.store.openMessage(mail.store.snapshot().messages[0])).toBe(true);
    expect(mail.store.snapshot().message).toMatchObject({ to, cc, body: 'Private body' });
    expect(mail.detail).not.toHaveBeenCalled();
  });

  it('checks accounts on restart while keeping the original five-day provider expiry', async () => {
    const { storage } = disk();
    const start = Date.now();
    const ttl = 5 * 24 * 60 * 60 * 1000;
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start);
    try {
      await session(storage).store.refresh();
      clock.mockReturnValue(start + ttl - 1);
      const next = session(storage);
      vi.mocked(next.client.accounts).mockResolvedValue([accounts[1]]);
      await next.store.poll();
      expect(next.providers).not.toHaveBeenCalled();
      expect(next.client.accounts).toHaveBeenCalledOnce();
      expect(next.store.snapshot()).toMatchObject({ accounts: [accounts[1]], accountId: 'b' });
      await next.store.poll();
      expect(next.client.accounts).toHaveBeenCalledOnce();
      expect(next.messages).toHaveBeenCalledTimes(2);
      clock.mockReturnValue(start + ttl);
      await next.store.refreshMessages();
      expect(next.providers).toHaveBeenCalledOnce();
      expect(next.client.accounts).toHaveBeenCalledTimes(2);
      expect(next.messages).toHaveBeenCalledTimes(3);
    } finally { clock.mockRestore(); }
  });

  it('keeps cached mail visible while a manual refresh discovers a newly linked account', async () => {
    const { storage } = disk();
    const mail = session(storage);
    const list = vi.mocked(mail.client.accounts).mockResolvedValueOnce([accounts[0]]);
    await mail.store.refresh();
    let finish!: (value: MailAccount[]) => void;
    list.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const pending = mail.store.refresh();
    await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(mail.store.snapshot()).toMatchObject({ accounts: [accounts[0]], showingCached: true, busy: true });
    expect(mail.store.snapshot().messages).toHaveLength(30);
    finish(accounts);
    expect(await pending).toBe(true);
    expect(mail.store.snapshot()).toMatchObject({ accounts, accountId: 'a' });
    expect(await mail.store.selectAllInboxes()).toBe(true);
    list.mockResolvedValue([]);
    await mail.store.refresh();
    expect(mail.store.snapshot()).toMatchObject({ accounts: [], accountId: '', allInboxes: false, messages: [] });
  });

  it('refreshes the directory once after a failed query and reconciles an externally unlinked account', async () => {
    const { storage } = disk();
    const mail = session(storage);
    await mail.store.refresh();
    vi.mocked(mail.client.accounts).mockResolvedValue([accounts[1]]);
    mail.messages.mockRejectedValueOnce(Error('client.mail.notFound'));
    await mail.store.refreshMessages();
    expect(mail.store.snapshot()).toMatchObject({ accountId: 'b', accounts: [accounts[1]], error: '' });
    expect(mail.messages).toHaveBeenCalledTimes(3);
    mail.messages.mockRejectedValue(Error('client.mail.unavailable'));
    expect(await mail.store.refreshMessages()).toBe(false);
    expect(mail.messages).toHaveBeenCalledTimes(5);
    expect(mail.providers).toHaveBeenCalledTimes(3);
    expect(mail.client.accounts).toHaveBeenCalledTimes(3);
  });

  it('restores the chosen account even when its first folder request never finished', async () => {
    const { storage } = disk();
    const first = session(storage);
    await first.store.refresh();
    let release!: () => void;
    vi.mocked(first.client.folders).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { release = resolve; });
      return [];
    });
    const switching = first.store.selectAccount('b');
    first.store.dispose();
    const next = session(storage);
    offlineSession(next);
    await next.store.refresh();
    expect(next.store.snapshot()).toMatchObject({ accountId: 'b', allInboxes: false, messages: [] });
    release();
    expect(await switching).toBe(false);
  });

  it('keeps the selected inbox when a different window finishes loading its list later', async () => {
    const { storage } = disk();
    const first = session(storage), other = session(storage);
    await first.store.refresh();
    await other.store.refresh();
    await first.store.selectAccount('b');
    await other.store.refreshMessages();
    const next = session(storage);
    offlineSession(next);
    await next.store.refresh();
    expect(next.store.snapshot()).toMatchObject({ accountId: 'b', showingCached: true });
    expect(next.store.snapshot().messages.every(row => row.accountId === 'b')).toBe(true);
  });

  it('shares the prefetch with the page and keeps loading the selected inbox after leaving', async () => {
    const { storage } = disk();
    const { client, providers, messages } = session(storage);
    const inbox = new MailboxSession(client, storage);
    const stop = inbox.start({ subscribe: () => () => {}, isVisible: () => true });
    const leave = inbox.enter(vi.fn());
    try {
      await vi.waitFor(() => expect(inbox.store.snapshot().busy).toBe(false));
      expect(providers).toHaveBeenCalledOnce();
      expect(messages).toHaveBeenCalledOnce();
      let release!: () => void;
      messages.mockImplementationOnce(async () => {
        await new Promise<void>(resolve => { release = resolve; });
        return { messages: rows(1), next: '', total: 1 };
      });
      const pending = inbox.store.selectAccount('b');
      leave();
      await vi.waitFor(() => expect(messages).toHaveBeenCalledTimes(2));
      release();
      expect(await pending).toBe(true);
      const exit = inbox.enter(vi.fn());
      expect(inbox.store.snapshot()).toMatchObject({ accountId: 'b', total: 1, busy: false });
      expect(providers).toHaveBeenCalledOnce();
      exit();
    } finally { stop(); }
  });

  it('updates a linked inbox from a push while away and coalesces repeated lifecycle events', async () => {
    const { storage } = disk();
    const { client, providers, messages } = session(storage);
    const inbox = new MailboxSession(client, storage);
    let wake!: () => void;
    let visible = true;
    const stop = inbox.start({ subscribe: cb => { wake = cb; return () => {}; }, isVisible: () => visible });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    try {
      await vi.waitFor(() => expect(messages).toHaveBeenCalledOnce());
      await inbox.store.selectAccount('b');
      visible = false;
      clock.mockReturnValue(now + 120_000);
      messages.mockResolvedValue({ messages: rows(2), next: '', total: 2 });
      client.inboxUnread.receive({ counts: { a: 0, b: 0 }, versions: { a: '1.0', b: '2.1' } });
      client.inboxUnread.receive({ counts: { a: 0, b: 1 }, versions: { a: '1.0', b: '2.2' } });
      wake();
      wake();
      await vi.waitFor(() => expect(inbox.store.snapshot().total).toBe(2));
      expect(providers).toHaveBeenCalledOnce();
      expect(inbox.store.snapshot().accountId).toBe('b');
    } finally { clock.mockRestore(); stop(); }
  });

  it.each([[5100, 4], [80, 70000]])('drops the continuation after trimming %i rows of %i characters', async (n, size) => {
    const { storage } = disk();
    const cache = new MailboxCache(storage);
    await cache.restore();
    cache.accounts(accounts, Date.now());
    const scope = { accountId: 'a', folderId: 'INBOX', query: '', allInboxes: false };
    const subject = 'x'.repeat(size);
    const messages = rows(n).map(row => ({ ...row, subject, accountId: 'a', folderId: 'INBOX',
      key: JSON.stringify(['a', 'INBOX', row.id]) }));
    cache.saveView({ ...scope, messages, next: 'beyond-retained-rows', total: n + 20 }, accounts, Date.now());
    const restored = new MailboxCache(storage);
    await restored.restore();
    expect(restored.view(scope)!.messages.length).toBeLessThan(n);
    expect(restored.view(scope)?.next).toBeUndefined();
  });

  it('displays all previously loaded rows and opens a local body while online refresh is pending', async () => {
    const { storage, bodies } = disk();
    const previous = session(storage);
    await previous.store.refresh();
    await previous.store.more();
    const first = previous.store.snapshot().messages[0];
    await previous.store.openMessage(first);
    previous.store.closeMessage();
    await previous.store.openMessage(first);
    expect(previous.detail).toHaveBeenCalledTimes(1);
    previous.store.dispose();

    const { client, providers, store, detail, messages } = session(storage);
    let offline!: (reason: Error) => void;
    providers.mockRejectedValue(Error('client.mail.unavailable'));
    vi.mocked(client.folders).mockRejectedValue(Error('client.mail.unavailable'));
    messages.mockReturnValueOnce(new Promise((_resolve, reject) => { offline = reject; }));
    const pending = store.refresh();
    await vi.waitFor(() => expect(store.snapshot().messages).toHaveLength(38));
    expect(store.snapshot()).toMatchObject({ busy: true, total: 38, showingCached: true });
    expect(store.canOpenMessage(first)).toBe(true);
    expect(await store.openMessage(first)).toBe(true);
    expect(store.snapshot().message).toMatchObject({ html: '<b>Private body</b>', unread: false });
    expect(detail).not.toHaveBeenCalled();
    offline(Error('client.mail.unavailable'));
    expect(await pending).toBe(false);
    expect(store.snapshot().messages).toHaveLength(38);
    expect(await storage.read()).not.toContain('Private body');
    expect(bodies.size).toBe(1);
  });

  it('updates the head first and removes disappeared bodies after confirming the last page', async () => {
    const { storage, bodies } = disk();
    const a = session(storage);
    await a.store.refresh();
    await a.store.more();
    await a.store.openMessage(a.store.snapshot().messages[0]);
    const b = session(storage);
    b.messages.mockImplementation(async (_id, _folder, before) => before
      ? { messages: rows(7, 31), total: 37, next: '' }
      : { messages: rows(30, 1), total: 37, next: 'second' });
    await b.store.refresh();
    expect(b.messages).toHaveBeenCalledOnce();
    expect(b.store.snapshot()).toMatchObject({ busy: false, total: 37, next: 'second' });
    expect(b.store.snapshot().messages[0].id).toBe('5.99');
    b.store.setVisibleRange(20, 31);
    await vi.waitFor(() => expect(b.store.snapshot().busy).toBe(false));
    expect(b.messages).toHaveBeenCalledTimes(2);
    expect(b.store.snapshot().messages).toHaveLength(37);
    expect(b.store.snapshot().messages[0].id).toBe('5.99');
    await vi.waitFor(() => expect(bodies.size).toBe(0));
  });

  it('retains all cached rows after a single-page refresh when the mailbox head and count are unchanged', async () => {
    const { storage } = disk();
    const a = session(storage);
    await a.store.refresh();
    await a.store.more();
    const b = session(storage);
    await b.store.refresh();
    expect(b.messages).toHaveBeenCalledTimes(1);
    expect(b.store.snapshot()).toMatchObject({ total: 38, next: '' });
    expect(b.store.snapshot().messages).toHaveLength(38);
    const older = rows(8, 30).map(row => ({ ...row, unread: false }));
    b.messages.mockResolvedValueOnce({ messages: older, total: 38, next: '' });
    b.store.setVisibleRange(28, 38);
    await vi.waitFor(() => expect(b.store.snapshot().busy).toBe(false));
    expect(b.messages).toHaveBeenCalledTimes(2);
    expect(b.store.snapshot().messages.at(-1)?.unread).toBe(false);
    expect(b.store.snapshot().next).toBe('');
  });

  it('discards a previous mailbox body when rebinding the same account ID and provider UID', async () => {
    const { storage } = disk();
    const a = session(storage);
    await a.store.refresh();
    await a.store.openMessage(a.store.snapshot().messages[0]);
    vi.spyOn(a.client, 'connect').mockResolvedValue(accounts[0]);
    expect(await a.store.connect('qq', accounts[0].email, 'sample-code')).toBe(true);
    a.detail.mockResolvedValue({ ...rows(1)[0], body: 'new mailbox', replyTo: '' });
    await a.store.openMessage(a.store.snapshot().messages[0]);
    expect(a.store.snapshot().message?.body).toBe('new mailbox');
    expect(a.detail).toHaveBeenCalledTimes(2);
  });

  it('closes a cached reader when a refreshed folder confirms its removal', async () => {
    const { storage } = disk();
    const a = session(storage);
    await a.store.refresh();
    await a.store.openMessage(a.store.snapshot().messages[0]);
    a.messages.mockResolvedValue({ messages: [], next: '', total: 0 });
    await a.store.refresh();
    expect(a.store.snapshot()).toMatchObject({ message: null, messages: [] });
  });

  it('fetches an uncached body while a background request is realigning changed list pages', async () => {
    const { storage } = disk();
    const a = session(storage);
    await a.store.refresh();
    await a.store.more();
    let finish!: () => void;
    const waiting = new Promise<void>(done => { finish = done; });
    const b = session(storage);
    b.messages.mockImplementation(async (_id, _folder, before) => {
      if (!before) return { messages: rows(30, 1), next: 'changed', total: 37 };
      await waiting;
      return { messages: rows(7, 31), next: '', total: 37 };
    });
    await b.store.refresh();
    expect(b.messages).toHaveBeenCalledOnce();
    const refreshing = b.store.more();
    await vi.waitFor(() => expect(b.messages).toHaveBeenCalledTimes(2));
    const row = b.store.snapshot().messages[1];
    b.detail.mockResolvedValue({ ...row, body: 'first open', replyTo: '', unread: false });
    expect(b.store.canOpenMessage(row)).toBe(true);
    expect(await b.store.openMessage(row)).toBe(true);
    finish();
    await refreshing;
    expect(b.store.snapshot().message?.key).toBe(row.key);
    expect(b.store.snapshot().messages.find(item => item.key === row.key)?.unread).toBe(false);
  });

  it('clears searches and bodies from an old UIDVALIDITY even for a partially loaded folder', async () => {
    const { storage, bodies } = disk();
    const a = session(storage);
    await a.store.refresh();
    await a.store.search('memo');
    await a.store.openMessage(a.store.snapshot().messages[0]);
    const changed = rows(30).map(row => ({ ...row, id: row.id.replace('5.', '6.') }));
    a.messages.mockResolvedValue({ messages: changed, total: 90, next: 'next' });
    await a.store.search('');
    a.messages.mockRejectedValue(Error('client.mail.unavailable'));
    await a.store.search('memo');
    expect(a.store.snapshot().messages).toEqual([]);
    await vi.waitFor(() => expect(bodies.size).toBe(0));
  });

  it('restores the active combined search, and clears a disconnected account from lists and bodies', async () => {
    const { storage, bodies } = disk();
    const a = session(storage);
    await a.store.refresh();
    await a.store.selectAllInboxes();
    await a.store.search('memo');
    await a.store.openMessage(a.store.snapshot().messages[0]);
    const b = session(storage);
    offlineSession(b);
    await b.store.refresh();
    expect(b.store.snapshot()).toMatchObject({ allInboxes: true, query: 'memo', total: 2, showingCached: true });
    const accountId = b.store.snapshot().messages[0].accountId;
    vi.spyOn(b.client, 'remove').mockResolvedValue(undefined);
    vi.mocked(b.client.accounts).mockResolvedValue(accounts.filter(item => item.id !== accountId));
    await b.store.disconnect(accountId);
    await vi.waitFor(() => expect(bodies.size).toBe(0));
    const c = session(storage);
    offlineSession(c);
    await c.store.refresh();
    expect(c.store.snapshot().accounts.map(item => item.id)).not.toContain(accountId);
    expect(c.store.snapshot().allInboxes).toBe(false);
  });

  it('never persists a detail arriving after its session was disposed', async () => {
    const data = disk();
    const a = session(data.storage);
    await a.store.refresh();
    let deliver!: (message: Awaited<ReturnType<typeof a.client.message>>) => void;
    a.detail.mockReturnValue(new Promise(done => { deliver = done; }));
    const reading = a.store.openMessage(a.store.snapshot().messages[0]);
    await vi.waitFor(() => expect(a.detail).toHaveBeenCalledOnce());
    a.store.dispose();
    deliver({ ...rows(1)[0], replyTo: '', body: 'Late private body' });
    expect(await reading).toBe(false);
    expect(data.bodies.size).toBe(0);
    const other = session(disk().storage);
    offlineSession(other);
    await other.store.refresh();
    expect(other.store.snapshot().messages).toEqual([]);
  });
  it('merges a confirmed read with a list refresh already running in another window', async () => {
    const { storage } = disk();
    const a = session(storage), b = session(storage);
    await a.store.refresh();
    await b.store.refresh();
    let finish!: () => void;
    const waiting = new Promise<void>(done => { finish = done; });
    b.messages.mockImplementationOnce(async () => {
      await waiting;
      return { messages: rows(30), next: 'more', total: 38 };
    });
    const refresh = b.store.refresh();
    await vi.waitFor(() => expect(b.messages).toHaveBeenCalledTimes(2));
    await a.store.openMessage(a.store.snapshot().messages[0]);
    finish();
    await refresh;
    const offline = session(storage);
    offlineSession(offline);
    await offline.store.refresh();
    expect(offline.store.snapshot().messages[0].unread).toBe(false);
  });

  it('preserves the newer snapshot when a slower window finishes its refresh last', async () => {
    const { storage } = disk();
    const a = session(storage), b = session(storage);
    await a.store.refresh();
    await b.store.refresh();
    let finish!: () => void;
    const waiting = new Promise<void>(done => { finish = done; });
    a.messages.mockImplementationOnce(async () => {
      await waiting;
      return { messages: [{ ...rows(1)[0], subject: 'old' }], total: 1, next: '' };
    });
    const older = a.store.refresh();
    await vi.waitFor(() => expect(a.messages).toHaveBeenCalledTimes(2));
    b.messages.mockResolvedValue({ messages: [{ ...rows(1)[0], subject: 'new' }], total: 1, next: '' });
    await b.store.refresh();
    finish();
    await older;
    const offline = session(storage);
    offlineSession(offline);
    await offline.store.refresh();
    expect(offline.store.snapshot().messages[0].subject).toBe('new');
  });

  it('discards a late body returned in another window after its account was removed', async () => {
    const { storage, bodies } = disk();
    const a = session(storage), b = session(storage);
    await a.store.refresh();
    await b.store.refresh();
    let finish!: () => void;
    const waiting = new Promise<void>(done => { finish = done; });
    b.detail.mockImplementationOnce(async () => {
      await waiting;
      return { ...rows(1)[0], body: 'late body', replyTo: '' };
    });
    const opening = b.store.openMessage(b.store.snapshot().messages[0]);
    await vi.waitFor(() => expect(b.detail).toHaveBeenCalledOnce());
    vi.spyOn(a.client, 'remove').mockResolvedValue(undefined);
    vi.mocked(a.client.accounts).mockResolvedValue([accounts[1]]);
    await a.store.disconnect('a');
    finish();
    await opening;
    const offline = session(storage);
    offlineSession(offline);
    await offline.store.refresh();
    expect(offline.store.snapshot().accounts).toEqual([accounts[1]]);
    expect(bodies.size).toBe(0);
  });
});
