import { describe, expect, it, vi } from 'vitest';
import { MailboxCache, cacheRequestTime, type MailboxCacheStorage } from '../../../../shared/mailbox/cache';
import { createMailboxClient, locateMail, type MailAccount, type MailFolder } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';

const accounts: MailAccount[] = [{ id: 'one', provider: 'qq', email: 'one@example.test' }];
const catalog = {
  providers: [], providerMethods: {},
  features: { search: false, richText: false, incrementalList: true, deferredFolderCounts: true },
};
const scope = { accountId: 'one', folderId: 'INBOX', allInboxes: false, query: '' };
const inbox = { id: 'INBOX', name: 'Inbox' };
const work = { id: 'Work', name: 'Work' };
const original = 'ab'.repeat(16);
const row = (uid: number, source = original) => ({
  id: '1.' + uid, unread: true, subject: String(uid), from: '', date: new Date(uid).toISOString(), source,
});
const detail = (uid: number) => locateMail({
  ...row(uid), unread: false, body: 'Body ' + uid, replyTo: '',
}, scope.accountId, scope.folderId);

function sharedDisk() {
  const bodies = new Map<string, string>();
  let saved: string | null = null;
  const storage: MailboxCacheStorage = {
    read: async () => saved,
    write: async value => { saved = value; },
    readDetail: async key => bodies.get(key) ?? null,
    writeDetail: async (key, value) => { bodies.set(key, value); },
    clearDetails: async prefix => {
      for (const key of bodies.keys()) if (key.startsWith(prefix)) bodies.delete(key);
    },
  };
  const restore = async () => {
    const cache = new MailboxCache(storage);
    await cache.restore();
    return cache;
  };
  return { storage, restore };
}

function windowWith(storage: MailboxCacheStorage, mail: ReturnType<typeof row>[]) {
  const client = createMailboxClient(vi.fn());
  vi.spyOn(client, 'providers').mockResolvedValue(catalog);
  vi.spyOn(client, 'accounts').mockResolvedValue(accounts);
  const quick = vi.spyOn(client, 'folderListing').mockResolvedValue({ folders: [inbox] });
  const counts = vi.spyOn(client, 'folders').mockResolvedValue([inbox]);
  vi.spyOn(client, 'messages').mockImplementation(async (_account, _folder, before) => {
    const from = before ? mail.findIndex(item => item.id === before) + 1 : 0;
    const messages = mail.slice(from, from + 30);
    return { messages, next: from + 30 < mail.length ? messages.at(-1)!.id : '',
      total: mail.length, source: mail[0]?.source };
  });
  vi.spyOn(client, 'message').mockResolvedValue({ ...mail[0], unread: false, body: 'Private', replyTo: '' });
  return { store: new MailboxStore(client, vi.fn(), storage), quick, counts };
}

describe('mail cache across windows', () => {
  it.each([false, true])('rejects slow folder counts after a fresher directory (rebind=%s)', async rebind => {
    const { storage, restore } = sharedDisk();
    const old = windowWith(storage, [row(1)]);
    let deliver!: (folders: MailFolder[]) => void;
    const late = new Promise<MailFolder[]>(resolve => { deliver = resolve; });
    old.quick.mockResolvedValueOnce({ folders: [inbox], countsPending: true });
    old.counts.mockReturnValueOnce(late);
    await old.store.refresh();

    const current = windowWith(storage, [row(2, rebind ? 'cd'.repeat(16) : original)]);
    current.quick.mockResolvedValue({ folders: [inbox, work] });
    expect(await current.store.refresh()).toBe(true);
    expect(await current.store.selectFolder('Work')).toBe(true);
    const [message] = current.store.snapshot().messages;
    expect(await current.store.openMessage(message)).toBe(true);
    await restore();
    if (!rebind) {
      await old.store.refresh();
      expect(old.quick).toHaveBeenCalledOnce();
    }
    deliver([{ ...inbox, total: 999 }]);
    await late;
    const offline = await restore();
    expect(offline.folders('one').map(item => item.id)).toEqual(['INBOX', 'Work']);
    expect(offline.view({ ...scope, folderId: 'Work' })?.messages[0].key).toBe(message.key);
    expect((await offline.detail(message.key))?.body).toBe('Private');
  });

  it('keeps another window’s read and newly arrived head while a stale window appends older pages', async () => {
    const { storage, restore } = sharedDisk();
    const mail = Array.from({ length: 120 }, (_, i) => row(120 - i));
    const older = windowWith(storage, mail);
    await older.store.refresh();
    const reader = await restore();
    reader.saveDetail(detail(120));
    mail[0].unread = false;
    expect(await older.store.more()).toBe(true);
    const first = (await restore()).view(scope)!;
    expect(first.messages).toHaveLength(60);
    expect(first.messages[0].unread).toBe(false);

    mail.unshift(row(121));
    const newer = windowWith(storage, mail);
    expect(await newer.store.refresh()).toBe(true);
    expect((await restore()).view(scope)?.messages[0].id).toBe('1.121');
    expect(await older.store.more()).toBe(true);
    expect((await restore()).view(scope)?.messages).toHaveLength(91);
    expect(await older.store.more()).toBe(true);
    const last = (await restore()).view(scope)!;
    expect(last.messages.map(item => item.id)).toEqual(mail.map(item => item.id));
    expect(last.messages[1].unread).toBe(false);
  });

  it('preserves confirmed reads on both sides of a refreshed interval', async () => {
    const { storage, restore } = sharedDisk();
    const mail = Array.from({ length: 120 }, (_, i) => row(120 - i));
    const cached = await restore();
    cached.saveDirectory(catalog, accounts, Date.now());
    cached.saveView({ ...scope, messages: mail.map(item => locateMail(item, 'one', 'INBOX')), total: 120 },
      accounts, cacheRequestTime());
    const { store } = windowWith(storage, mail);
    await store.refresh();
    const reader = await restore();
    reader.saveDetail(detail(120));
    reader.saveDetail(detail(3));
    await restore();
    mail[60].unread = false;
    store.setVisibleRange(58, 62);
    await vi.waitFor(() => expect(store.snapshot().busy).toBe(false));
    const saved = (await restore()).view(scope)!;
    expect(saved.messages.filter(item => !item.unread).map(item => item.id)).toEqual(['1.120', '1.60', '1.3']);
  });

  it('leaves a newer list intact when the cached continuation anchor has disappeared', async () => {
    const { restore } = sharedDisk();
    const current = await restore();
    const save = (cache: MailboxCache, ids: number[], from: number) => cache.saveView({
      ...scope, messages: ids.map(uid => locateMail(row(uid), 'one', 'INBOX')), total: ids.length,
    }, accounts, cacheRequestTime(), { from, to: ids.length });
    current.saveDirectory(catalog, accounts, Date.now());
    save(current, [5, 4, 3], 0);
    const old = await restore();
    save(current, [7, 6, 5, 4], 0);
    save(old, [5, 4, 3, 2, 1], 3);
    expect((await restore()).view(scope)?.messages.map(item => item.id)).toEqual(['1.7', '1.6', '1.5', '1.4']);
  });

  it('keeps the latest head without restoring deleted rows after a jump reaches the end', async () => {
    const { restore } = sharedDisk();
    const current = await restore();
    const rows = (...uids: number[]) => uids.map(uid => locateMail(row(uid), 'one', 'INBOX'));
    current.saveDirectory(catalog, accounts, Date.now());
    current.saveView({ ...scope, messages: rows(4, 3, 2, 1), total: 4 }, accounts, cacheRequestTime());
    const old = await restore();
    current.saveView({ ...scope, messages: rows(5, 4, 3, 2, 1), total: 5 }, accounts, cacheRequestTime());
    old.saveView({ ...scope, messages: rows(4, 3, 2), total: 4, history: { depth: 4 } }, accounts,
      cacheRequestTime(), { from: 2, to: 3, hasMore: false });
    expect((await restore()).view(scope)?.messages.map(item => item.id)).toEqual(['1.5', '1.4', '1.3', '1.2']);
  });

  it.each(['preview', 'opened'] as const)('rejects late %s writes for deleted mail on legacy storage', async mode => {
    const { storage, restore } = sharedDisk();
    const current = await restore();
    current.saveDirectory(catalog, accounts, Date.now());
    current.saveView({ ...scope, messages: [detail(2), detail(1)], total: 2 }, accounts, cacheRequestTime());
    const stale = await restore();
    const earlier = current.detailStamp(detail(1));
    current.saveView({ ...scope, messages: [detail(2)], total: 1 }, accounts, cacheRequestTime());
    expect(current.saveDetail(detail(1), mode, earlier)).toBe(false);
    stale.saveDetail(detail(1), mode);
    stale.saveDetail(detail(2), mode);
    const after = await restore();
    expect(await storage.readDetail!(detail(1).key)).toBeNull();
    expect(after.hasDetail(detail(1).key)).toBe(false);
    expect((await after.detail(detail(2).key))?.body).toBe('Body 2');
  });
});
