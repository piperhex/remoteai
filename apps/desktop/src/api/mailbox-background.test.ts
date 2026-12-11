import { expect, it, vi } from 'vitest';
import { cacheRequestTime, MailboxCache } from '../../../../shared/mailbox/cache';
import { createMailboxClient, locateMail, type MailAccount } from '../../../../shared/mailbox/client';
import { MailboxSession } from '../../../../shared/mailbox/useMailboxSession';

const pageSize = 30;
const depth = 3_000;
const source = 'ab'.repeat(16);
const accounts: MailAccount[] = ['a', 'b'].map(id => ({ id, email: id + '@example.test', provider: 'qq' }));
const catalog = { providers: [], providerMethods: {}, features: { incrementalList: true, search: false, richText: false } };
const row = (uid: number) => ({ id: '1.' + uid, subject: String(uid), from: '', date: new Date(uid).toISOString(),
  source, unread: true });

async function seededSession(allInboxes: boolean) {
  let disk: string | null = null;
  const storage = { read: async () => disk, write: async (value: string) => { disk = value; } };
  const cache = new MailboxCache(storage);
  const scope = { allInboxes, accountId: allInboxes ? '' : 'a', folderId: 'INBOX', query: '' };
  const accountFor = (uid: number) => allInboxes && uid % 2 === 0 ? 'b' : 'a';
  const messages = Array.from({ length: depth }, (_, i) => locateMail(row(depth - i), accountFor(depth - i), 'INBOX'));
  cache.saveDirectory(catalog, accounts, Date.now());
  cache.rememberSelection(scope);
  cache.saveView({ ...scope, messages, total: depth, next: '' }, accounts, cacheRequestTime());

  const client = createMailboxClient(vi.fn());
  vi.spyOn(client, 'accounts').mockResolvedValue(accounts);
  vi.spyOn(client, 'folders').mockResolvedValue([{ id: 'INBOX', name: 'Inbox' }]);
  const updated = Array.from({ length: depth + 1 }, (_, i) => row(depth + 1 - i))
    .filter(item => item.id !== '1.5').map(item => item.id === '1.4' ? { ...item, unread: false } : item);
  const lists = accounts.map(account => updated.filter(item => accountFor(Number(item.subject)) === account.id));
  const pages = vi.spyOn(client, 'messages').mockImplementation(async (account, _folder, before) => {
    const list = lists[account === 'a' ? 0 : 1];
    const offset = before ? list.findIndex(item => item.id === before) + 1 : 0;
    const messages = list.slice(offset, offset + pageSize);
    const next = offset + messages.length < list.length ? messages[messages.length - 1].id : '';
    return { source, messages, next, total: list.length };
  });
  return { mailbox: new MailboxSession(client, storage), storage, scope, pages };
}

it.each([false, true])('defers cached history until entry, including on an immediate return (combined=%s)', async all => {
  const { mailbox, storage, scope, pages } = await seededSession(all);
  let wake!: () => void;
  const firstPages = all ? ['a', 'b'] : ['a'];
  const stop = mailbox.start({ subscribe: callback => { wake = callback; return () => {}; }, isVisible: () => true });
  const idle = () => vi.waitFor(() => expect(mailbox.store.snapshot().busy).toBe(false));
  const clock = vi.spyOn(Date, 'now');
  try {
    await idle();
    for (let tick = 0; tick < 2; tick++) {
      expect(pages.mock.calls.map(([id, , before]) => [id, before])).toEqual(firstPages.map(id => [id, '']));
      expect(mailbox.store.snapshot().messages[0].id).toBe('1.' + (depth + 1));
      const saved = new MailboxCache(storage);
      await saved.restore();
      expect(saved.view(scope)?.messages[0].id).toBe('1.' + (depth + 1));
      expect(saved.view(scope)?.messages.at(-1)?.id).toBe('1.1');
      expect(saved.view(scope)?.history?.depth).toBe(depth);
      expect(saved.view(scope)?.next).toBeUndefined();
      if (tick === 0) {
        clock.mockReturnValue(Date.now() + 60_000);
        pages.mockClear();
        wake();
        wake();
        await idle();
      }
    }
    const exit = mailbox.enter(vi.fn());
    await idle();
    const rows = mailbox.store.snapshot().messages;
    expect(rows).toHaveLength(depth);
    expect(rows.some(item => item.id === '1.5')).toBe(false);
    expect(rows.find(item => item.id === '1.4')?.unread).toBe(false);
    expect(mailbox.store.snapshot().next).toBe('');
    exit();
  } finally { stop(); clock.mockRestore(); }
});

it('stops deep paging when a retained mailbox is hidden and resumes when it becomes visible', async () => {
  const { mailbox, pages } = await seededSession(false);
  const read = pages.getMockImplementation()!;
  let unblock!: () => void;
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  pages.mockImplementation(async (...args) => {
    if (args[2]) await gate;
    return read(...args);
  });
  const leave = mailbox.enter(vi.fn());
  const stop = mailbox.start({ subscribe: () => () => {}, isVisible: () => true });
  try {
    await vi.waitFor(() => expect(pages).toHaveBeenCalledTimes(2));
    mailbox.setPageActive(false);
    unblock();
    await vi.waitFor(() => expect(mailbox.store.snapshot().busy).toBe(false));
    expect(pages).toHaveBeenCalledTimes(2);
    mailbox.setPageActive(true);
    await vi.waitFor(() => expect(mailbox.store.snapshot().messages.at(-1)?.id).toBe('1.1'));
    await vi.waitFor(() => expect(mailbox.store.snapshot().busy).toBe(false));
    expect(mailbox.store.snapshot().messages).toHaveLength(depth);
    expect(mailbox.store.snapshot().messages.some(item => item.id === '1.5')).toBe(false);
  } finally { unblock(); leave(); stop(); }
});
