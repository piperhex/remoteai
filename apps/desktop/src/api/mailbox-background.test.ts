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

it.each([false, true])('keeps deep history offline and only checks the viewport on entry (combined=%s)', async all => {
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
        const unread = mailbox.client.inboxUnread;
        unread.receive({ counts: { a: 0, b: 0 }, versions: { a: '1.0', b: '2.1' } });
        unread.receive({ counts: { a: 1, b: 0 }, versions: { a: '1.1', b: '2.1' } });
        wake();
        wake();
        await idle();
      }
    }
    const exit = mailbox.enter(vi.fn());
    mailbox.store.setVisibleRange(0, 10);
    await idle();
    expect(pages.mock.calls.map(([id, , before]) => [id, before])).toEqual(firstPages.map(id => [id, '']));
    expect(mailbox.store.snapshot().messages.at(-1)?.id).toBe('1.1');
    pages.mockClear();
    mailbox.store.setVisibleRange(depth - 10, depth + 1);
    await idle();
    expect(pages).toHaveBeenCalledTimes(firstPages.length);
    expect(pages.mock.calls.every(([, , before]) => /^1\.\d{1,2}$/.test(before))).toBe(true);
    const rows = mailbox.store.snapshot().messages;
    expect(rows).toHaveLength(depth);
    expect(rows.some(item => item.id === '1.5')).toBe(false);
    expect(rows.find(item => item.id === '1.4')?.unread).toBe(false);
    expect(mailbox.store.snapshot().next).toBe('');
    pages.mockClear();
    mailbox.store.setVisibleRange(1490, 1500);
    await idle();
    expect(pages).toHaveBeenCalledTimes(firstPages.length);
    const checked = mailbox.store.snapshot().messages;
    expect(checked.map(item => item.id)).toEqual(rows.map(item => item.id));
    expect(checked.find(item => item.id === '1.4')?.unread).toBe(false);
    expect(mailbox.store.snapshot().next).toBe('');
    exit();
  } finally { stop(); clock.mockRestore(); }
});

it('stops checking unseen spans when hidden and checks the new visible range on return', async () => {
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
    await vi.waitFor(() => expect(mailbox.store.snapshot().busy).toBe(false));
    expect(pages).toHaveBeenCalledOnce();
    mailbox.store.setVisibleRange(25, 35);
    await vi.waitFor(() => expect(pages).toHaveBeenCalledTimes(2));
    mailbox.store.setVisibleRange(150, 200);
    mailbox.setPageActive(false);
    unblock();
    await vi.waitFor(() => expect(mailbox.store.snapshot().busy).toBe(false));
    expect(pages).toHaveBeenCalledTimes(2);
    mailbox.setPageActive(true);
    mailbox.store.setVisibleRange(depth - 10, depth + 1);
    await vi.waitFor(() => expect(mailbox.store.snapshot().messages.at(-1)?.id).toBe('1.1'));
    await vi.waitFor(() => expect(mailbox.store.snapshot().busy).toBe(false));
    expect(mailbox.store.snapshot().messages).toHaveLength(depth);
    expect(mailbox.store.snapshot().messages.some(item => item.id === '1.5')).toBe(false);
    expect(pages).toHaveBeenCalledTimes(3);
  } finally { unblock(); leave(); stop(); }
});
