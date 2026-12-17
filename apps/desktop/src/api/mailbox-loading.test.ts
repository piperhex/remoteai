import { describe, expect, it, vi } from 'vitest';
import { MailboxCache, cacheRequestTime } from '../../../../shared/mailbox/cache';
import {
  createMailboxClient, locateMail, type MailAccount, type MailFolder, type MailMessage, type MailPage,
} from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';

const accounts: MailAccount[] = ['one', 'two'].map(id => ({ id, email: id + '@example.test', provider: 'qq' }));
const inbox = { id: 'INBOX', name: 'Inbox' };
const sent = { id: 'Sent', name: 'Sent' };
const catalog = {
  providers: [], providerMethods: {}, features: { incrementalList: true, search: true, richText: false },
};
const source = 'ab'.repeat(16);
const row = (uid: number, validity = 1) => ({
  id: validity + '.' + uid, date: new Date(uid * 1000).toISOString(), subject: String(uid),
  from: '', unread: true, source,
});
const page = (uid: number, total = 1): MailPage => ({ messages: [row(uid)], total, next: '', source });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

function setup() {
  let raw: string | null = null;
  const storage = { read: async () => raw, write: async (value: string) => { raw = value; } };
  const client = createMailboxClient(vi.fn());
  vi.spyOn(client, 'providers').mockResolvedValue(catalog);
  vi.spyOn(client, 'accounts').mockResolvedValue(accounts);
  const folders = vi.spyOn(client, 'folders').mockResolvedValue([inbox, sent]);
  const messages = vi.spyOn(client, 'messages').mockResolvedValue(page(1));
  const store = new MailboxStore(client, vi.fn(), storage);
  return { client, folders, messages, store, storage };
}

describe('mailbox first page', () => {
  it('reuses a known row only while its account, folder and UID are unchanged', () => {
    const known = locateMail(row(7), 'one', 'INBOX');
    expect(locateMail(known, 'one', 'INBOX')).toBe(known);
    expect(locateMail(known, 'two', 'INBOX').key).not.toBe(known.key);
    expect(locateMail(known, 'one', 'Sent').key).not.toBe(known.key);
    expect(locateMail({ ...known, id: '1.8' }, 'one', 'INBOX').key).not.toBe(known.key);
  });

  it('keeps the standard inbox usable when the first directory read fails and retries on refresh', async () => {
    const { store, folders, messages } = setup();
    folders.mockRejectedValueOnce(Error('client.mail.unavailable'));
    expect(store.snapshot().catalogLoaded).toBe(false);
    expect(await store.refresh()).toBe(true);
    expect(store.snapshot()).toMatchObject({ catalogLoaded: true, busy: false, error: '', folderId: 'INBOX' });
    expect(store.snapshot().folders).toMatchObject([{ id: 'INBOX', total: 1 }]);
    expect(store.snapshot().messages[0].id).toBe('1.1');
    expect(messages.mock.invocationCallOrder[0]).toBeLessThan(folders.mock.invocationCallOrder[0]);
    expect(await store.refresh()).toBe(true);
    expect(folders).toHaveBeenCalledTimes(2);
    expect(store.snapshot().folders.map(item => item.id)).toEqual(['INBOX', 'Sent']);
    store.dispose();
    expect(store.snapshot().catalogLoaded).toBe(false);
  });

  it('restores an account offline when the list was saved before its folders could be discovered', async () => {
    const { store, storage, folders, messages } = setup();
    await store.refresh();
    folders.mockRejectedValueOnce(Error('client.mail.unavailable'));
    messages.mockResolvedValueOnce(page(9));
    expect(await store.selectAccount('two')).toBe(true);
    const offline = createMailboxClient(vi.fn().mockRejectedValue(Error('client.mail.unavailable')));
    const restored = new MailboxStore(offline, vi.fn(), storage);
    expect(await restored.refresh()).toBe(false);
    expect(restored.snapshot()).toMatchObject({
      accountId: 'two', folderId: 'INBOX', showingCached: true, messages: [{ accountId: 'two', id: '1.9' }],
    });
  });

  it('shows the account and releases paging before a slow folder list, while preserving the newer total', async () => {
    const { folders, messages, store } = setup();
    const slow = deferred<MailFolder[]>();
    folders.mockReturnValueOnce(slow.promise);
    messages.mockResolvedValueOnce({ ...page(2, 2), next: '1.2' }).mockResolvedValueOnce(page(1, 2));
    const initial = store.refresh();
    await vi.waitFor(() => expect(store.snapshot().busy).toBe(false));
    expect(await initial).toBe(true);
    expect(store.snapshot()).toMatchObject({ accountId: 'one', folderId: 'INBOX', total: 2, next: '1.2' });
    expect(store.snapshot().messages.map(item => item.id)).toEqual(['1.2']);
    await store.more();
    expect(store.snapshot().messages.map(item => item.id)).toEqual(['1.2', '1.1']);
    slow.resolve([{ ...inbox, total: 1 }, { ...sent, total: 22 }]);
    await vi.waitFor(() => expect(store.snapshot().folders.map(item => item.total)).toEqual([2, 22]));
    expect(folders).toHaveBeenCalledOnce();
  });

  it('coalesces simultaneous discovery and ignores an old account after navigation', async () => {
    const { store, folders } = setup();
    const slow = deferred<MailFolder[]>();
    folders.mockReturnValueOnce(slow.promise);
    await store.refresh();
    await store.refresh();
    expect(folders).toHaveBeenCalledOnce();
    await store.selectAccount('two');
    slow.resolve([inbox, { id: 'Private', name: 'Private' }]);
    await slow.promise;
    await store.refreshMessages();
    expect(folders).toHaveBeenCalledTimes(2);
    expect(store.snapshot().accountId).toBe('two');
    expect(store.snapshot().folders.map(item => item.id)).toEqual(['INBOX', 'Sent']);
  });

  it('keeps previously discovered folders and the selected folder when counting mail fails', async () => {
    const { store, folders, messages } = setup();
    await store.refresh();
    await store.selectFolder('Sent');
    folders.mockRejectedValueOnce(Error('client.mail.unavailable'));
    messages.mockResolvedValueOnce(page(2));
    expect(await store.refresh()).toBe(true);
    expect(store.snapshot()).toMatchObject({ accountId: 'one', folderId: 'Sent', busy: false, error: '' });
    expect(store.snapshot().folders.map(item => item.id)).toEqual(['INBOX', 'Sent']);
    expect(store.snapshot().messages[0]).toMatchObject({ id: '1.2', accountId: 'one', folderId: 'Sent' });
  });

  it('falls back only after the saved folder is confirmed missing and remembers the replacement', async () => {
    const { store, folders, messages, storage } = setup();
    await store.refresh();
    await store.selectFolder('Sent');
    const slow = deferred<MailFolder[]>();
    folders.mockReturnValueOnce(slow.promise);
    messages.mockClear().mockRejectedValueOnce(Error('client.mail.notFound')).mockResolvedValueOnce(page(8));
    const pending = store.refresh();
    await vi.waitFor(() => expect(messages).toHaveBeenCalledOnce());
    expect(store.snapshot().messages[0].folderId).toBe('Sent');
    slow.resolve([inbox]);
    expect(await pending).toBe(true);
    expect(messages.mock.calls.map(call => call[1])).toEqual(['Sent', 'INBOX']);
    expect(store.snapshot()).toMatchObject({ folderId: 'INBOX', messages: [{ id: '1.8' }] });
    const saved = await new MailboxCache(storage).restore();
    expect(saved.selection?.folderId).toBe('INBOX');
    expect(saved.views.some(item => item.folderId === 'Sent')).toBe(false);
  });

  it('accepts a nonstandard inbox selected by the directory on older servers', async () => {
    const { store, folders, messages } = setup();
    folders.mockResolvedValueOnce([{ id: 'provider-inbox', name: 'INBOX' }]);
    messages.mockRejectedValueOnce(Error('client.mail.notFound'));
    expect(await store.refresh()).toBe(true);
    expect(messages.mock.calls.map(call => call[1])).toEqual(['INBOX', 'provider-inbox']);
    expect(store.snapshot().folderId).toBe('provider-inbox');
  });

  it.each([false, true])('drops a pending read after the same UID is rebound (combined=%s)', async all => {
    const { store, client, messages } = setup();
    const waiting = deferred<MailMessage>();
    const detail = vi.spyOn(client, 'message').mockReturnValueOnce(waiting.promise);
    await store.refresh();
    if (all) await store.selectAllInboxes();
    const initial = store.snapshot().messages.find(item => item.accountId === 'one')!;
    const open = store.openMessage(initial);
    await vi.waitFor(() => expect(detail).toHaveBeenCalledOnce());
    const replacement = { ...row(1), source: 'cd'.repeat(16), subject: 'Replacement' };
    messages.mockImplementation(async id => id === 'one'
      ? { ...page(1), source: replacement.source, messages: [replacement] } : page(1));
    expect(await store.refresh()).toBe(true);
    waiting.resolve({ ...row(1), body: 'Old', replyTo: '', unread: false });
    expect(await open).toBe(false);
    const current = store.snapshot().messages.find(item => item.accountId === 'one')!;
    expect(current).toMatchObject({ key: initial.key, unread: true, subject: 'Replacement' });
    expect(store.snapshot().message).toBeNull();
    detail.mockResolvedValueOnce({ ...replacement, body: 'New', replyTo: '' });
    expect(await store.openMessage(current)).toBe(true);
    expect(detail).toHaveBeenCalledTimes(2);
    expect(store.snapshot().message?.body).toBe('New');
  });
});

describe('folder counts', () => {
  function deferredCounts() {
    const context = setup();
    vi.mocked(context.client.providers).mockResolvedValue({
      ...catalog, features: { ...catalog.features, deferredFolderCounts: true },
    });
    const quick = vi.spyOn(context.client, 'folderListing').mockResolvedValue({
      folders: [inbox, sent], countsPending: true,
    });
    return { ...context, quick };
  }

  it('accepts folder navigation while counting and preserves current page totals over slow counts', async () => {
    const { store, messages, folders, quick } = deferredCounts();
    const slow = deferred<MailFolder[]>();
    folders.mockReturnValueOnce(slow.promise);
    messages.mockResolvedValueOnce(page(3, 3)).mockResolvedValueOnce(page(9, 9));
    await store.refresh();
    expect(messages.mock.invocationCallOrder[0]).toBeLessThan(quick.mock.invocationCallOrder[0]);
    expect(store.snapshot().folders.map(item => item.total)).toEqual([3, undefined]);
    expect(await store.selectFolder('Sent')).toBe(true);
    expect(store.snapshot()).toMatchObject({ folderId: 'Sent', total: 9, busy: false, messages: [{ id: '1.9' }] });
    slow.resolve([{ ...inbox, total: 4 }, { ...sent, total: 7 }]);
    await vi.waitFor(() => expect(store.snapshot().folders.map(item => item.total)).toEqual([4, 9]));
    expect(quick).toHaveBeenCalledOnce();
    expect(folders).toHaveBeenCalledOnce();
  });

  it('keeps usable folders and page totals if deferred counts fail', async () => {
    const { store, folders, quick } = deferredCounts();
    folders.mockRejectedValueOnce(Error('client.mail.unavailable'));
    await store.refresh();
    expect(store.snapshot()).toMatchObject({ error: '', total: 1, folders: [{ id: 'INBOX', total: 1 }, sent] });
    expect(await store.selectFolder('Sent')).toBe(true);
    expect(store.snapshot()).toMatchObject({ error: '', folderId: 'Sent', messages: [{ folderId: 'Sent' }] });
    expect(quick).toHaveBeenCalledOnce();
    expect(folders).toHaveBeenCalledOnce();
  });

  it('ignores counts for a previous account and skips a redundant request when LIST-STATUS succeeds', async () => {
    const { store, folders, quick } = deferredCounts();
    const slow = deferred<MailFolder[]>();
    folders.mockReturnValueOnce(slow.promise);
    await store.refresh();
    await store.refresh();
    expect(quick).toHaveBeenCalledOnce();
    quick.mockResolvedValueOnce({ folders: [inbox, { ...sent, total: 14 }] });
    await store.selectAccount('two');
    slow.resolve([inbox, { id: 'Private', name: 'Private' }]);
    await slow.promise;
    await store.refreshMessages();
    expect(store.snapshot().folders.map(item => [item.id, item.total])).toEqual([['INBOX', 1], ['Sent', 14]]);
    expect(quick).toHaveBeenCalledTimes(2);
    expect(folders).toHaveBeenCalledOnce();
  });

  it('uses the legacy endpoint unless deferred counts are advertised', async () => {
    const { store, folders, client } = setup();
    const quick = vi.spyOn(client, 'folderListing');
    await store.refresh();
    expect(quick).not.toHaveBeenCalled();
    expect(folders).toHaveBeenCalledOnce();
  });
});

describe('progressive combined inbox', () => {
  it('allows reading early results and only advances the global cursor after both streams arrive', async () => {
    const { store, client, messages } = setup();
    await store.refresh();
    const slow = deferred<MailPage>();
    const reading = deferred<MailMessage>();
    messages.mockResolvedValueOnce(page(3)).mockReturnValueOnce(slow.promise);
    vi.spyOn(client, 'message').mockReturnValueOnce(reading.promise);
    const loading = store.selectAllInboxes();
    await vi.waitFor(() => expect(store.snapshot().messages.map(item => item.id)).toEqual(['1.3']));
    expect(store.snapshot()).toMatchObject({ busy: true, total: null, next: '', allInboxes: true });
    const open = store.openMessage(store.snapshot().messages[0]);
    await vi.waitFor(() => expect(client.message).toHaveBeenCalledOnce());
    const newer = Array.from({ length: 30 }, (_, i) => row(50 - i));
    slow.resolve({ messages: newer, source, total: newer.length, next: '' });
    expect(await loading).toBe(true);
    expect(store.snapshot().messages.map(item => item.id)).toEqual([...newer.map(item => item.id), '1.3']);
    expect(store.snapshot()).toMatchObject({ busy: false, total: 31, next: 'more' });
    reading.resolve({ ...row(3), unread: false, body: 'Readable', replyTo: '' });
    expect(await open).toBe(true);
    expect(store.snapshot().message?.body).toBe('Readable');
    await store.more();
    expect(store.snapshot().messages.at(-1)).toMatchObject({ id: '1.3', accountId: 'one', unread: false });
    expect(store.snapshot().messages).toHaveLength(31);
    expect(store.snapshot().next).toBe('');
  });

  it('retains the visible portion of the fast inbox when a later response fills the global first page', async () => {
    const { store, messages } = setup();
    await store.refresh();
    const slow = deferred<MailPage>();
    const first = Array.from({ length: 30 }, (_, i) => row(30 - i));
    messages.mockResolvedValueOnce({ messages: first, next: '', total: 30 }).mockReturnValueOnce(slow.promise);
    const loading = store.selectAllInboxes();
    await vi.waitFor(() => expect(store.snapshot().messages).toHaveLength(30));
    store.setVisibleRange(17, 24);
    const newer = Array.from({ length: 30 }, (_, i) => row(60 - i));
    slow.resolve({ messages: newer, next: '', total: 30 });
    await loading;
    store.setVisibleRange(47, 54);
    await vi.waitFor(() => expect(store.snapshot().busy).toBe(false));
    expect(store.snapshot().messages.map(item => item.id)).toEqual([...newer, ...first].map(item => item.id));
    expect(store.snapshot().next).toBe('');
    expect(messages).toHaveBeenCalledTimes(3);
  });

  it('keeps slow account mail visible until its updated results arrive', async () => {
    const { store, messages } = setup();
    await store.refresh();
    messages.mockResolvedValueOnce(page(5)).mockResolvedValueOnce(page(4));
    await store.selectAllInboxes();
    const slow = deferred<MailPage>();
    messages.mockResolvedValueOnce(page(8)).mockReturnValueOnce(slow.promise);
    const loading = store.refreshMessages();
    await vi.waitFor(() => expect(store.snapshot().messages.map(item => item.id)).toEqual(['1.8', '1.4']));
    expect(store.snapshot()).toMatchObject({ showingCached: true, total: null, next: '' });
    slow.resolve(page(9));
    expect(await loading).toBe(true);
    expect(store.snapshot().messages.map(item => item.id)).toEqual(['1.9', '1.8']);
    expect(store.snapshot()).toMatchObject({ showingCached: false, total: 2, next: '' });
  });
});

describe('on-demand history', () => {
  function seeded(combined: boolean, opaque = false) {
    const fixture = setup();
    const scope = { accountId: combined ? '' : 'one', allInboxes: combined, folderId: 'INBOX', query: '' };
    const cache = new MailboxCache(fixture.storage);
    const account = (uid: number) => combined && uid % 2 === 0 ? 'two' : 'one';
    const rows = Array.from({ length: 180 }, (_, index) => row(180 - index));
    const previous = rows.slice(0, 120).map(item => locateMail(item, account(Number(item.subject)), scope.folderId));
    cache.saveDirectory(catalog, accounts, Date.now());
    cache.rememberSelection(scope);
    cache.saveView({ ...scope, messages: previous, total: rows.length }, accounts, cacheRequestTime());
    fixture.messages.mockImplementation(async (id, _folder, before) => {
      const stream = rows.filter(item => account(Number(item.subject)) === id);
      const from = before ? (opaque ? Number(before.slice(6)) : stream.findIndex(item => item.id === before) + 1) : 0;
      if (before && !from) throw Error('client.mail.changed');
      const messages = stream.slice(from, from + 30);
      const cursor = opaque ? 'token-' + (from + 30) : messages.at(-1)?.id;
      return { source, total: stream.length, messages, next: from + 30 < stream.length ? cursor! : '' };
    });
    const idle = () => vi.waitFor(() => expect(fixture.store.snapshot().busy).toBe(false));
    return { ...fixture, rows, idle, scope };
  }

  it.each([false, true])('uses a nearby cursor when the cached anchor was deleted (combined=%s)', async all => {
    const { store, messages, rows, idle } = seeded(all);
    rows.splice(86, 1);
    rows[94] = { ...rows[94], unread: false };
    await store.refresh();
    expect(store.snapshot().messages).toHaveLength(120);
    messages.mockClear();
    store.setVisibleRange(95, 99);
    await idle();
    expect(messages).toHaveBeenCalledTimes(all ? 4 : 2);
    expect(messages.mock.calls.every(([, , before]) => !!before)).toBe(true);
    expect(store.snapshot().messages.map(item => item.id)).toEqual(rows.slice(0, 119).map(item => item.id));
    expect(store.snapshot().messages[94].unread).toBe(false);
    expect(store.snapshot().error).toBe('');
  });

  it.each([false, true])('restarts at the head once if nearby anchors are invalid (combined=%s)', async all => {
    const { store, messages, idle } = seeded(all);
    const sourceRead = messages.getMockImplementation()!;
    messages.mockImplementation(async (...args) => {
      if (args[2]) throw Error('client.mail.changed');
      return sourceRead(...args);
    });
    await store.refresh();
    messages.mockClear();
    store.setVisibleRange(90, 100);
    await idle();
    expect(messages).toHaveBeenCalledTimes(all ? 6 : 3);
    expect(store.snapshot().messages).toHaveLength(30);
    expect(store.snapshot()).toMatchObject({ error: '', partialAccountIds: [], showingCached: false });
    expect(store.snapshot().next).toBeTruthy();
  });

  it.each([false, true])('continues at the tail after jumping back to an earlier page (combined=%s)', async all => {
    const { store, messages, rows, idle } = seeded(all);
    await store.refresh();
    store.setVisibleRange(112, 116);
    await idle();
    expect(store.snapshot().messages).toHaveLength(134);
    store.setVisibleRange(50, 54);
    await idle();
    expect(store.snapshot().messages).toHaveLength(134);
    messages.mockClear();
    expect(await store.more()).toBe(true);
    expect(messages.mock.calls.map(([, , before]) => before).sort()).toEqual(all ? ['1.47', '1.48'] : ['1.47']);
    expect(store.snapshot().messages.map(item => item.id)).toEqual(rows.slice(0, 164).map(item => item.id));
    await store.more();
    expect(store.snapshot().messages.map(item => item.id)).toEqual(rows.map(item => item.id));
    expect(store.snapshot().next).toBe('');
  });

  it('follows opaque cursors in order and stops after reaching the visible range', async () => {
    const { store, messages, idle } = seeded(false, true);
    await store.refresh();
    expect(messages).toHaveBeenCalledOnce();
    store.setVisibleRange(50, 54);
    await idle();
    expect(messages.mock.calls.map(([, , before]) => before)).toEqual(['', 'token-30', 'token-60']);
    expect(store.snapshot().messages).toHaveLength(120);
    expect(store.snapshot().next).toBeTruthy();
  });

  it.each([1, 40])('does not skip across an unconfirmed stream after %i new messages', async count => {
    const { store, rows, idle } = seeded(true);
    const arrivals = Array.from({ length: count }, (_, i) => row(181 + (count - i - 1) * 2));
    if (count === 1) {
      arrivals[0].date = new Date(121500).toISOString();
      rows.splice(59, 0, ...arrivals);
    } else rows.unshift(...arrivals);
    await store.refresh();
    const check = async (start: number) => { store.setVisibleRange(start, start + 8); await idle(); };
    await check(count === 1 ? 104 : 65);
    for (let i = 0; i < 10 && store.snapshot().next; i++) { await store.more(); await idle(); }
    await check(65);
    await check(30);
    expect(store.snapshot()).toMatchObject({ total: rows.length, next: '', error: '' });
    expect(store.snapshot().messages.map(item => item.id)).toEqual(rows.map(item => item.id));
  });

  it('recovers if the anchor of an unavailable stream is deleted before retry', async () => {
    const { store, messages, rows, idle } = seeded(true);
    const read = messages.getMockImplementation()!;
    let disconnected = false;
    messages.mockImplementation(async (...args) => {
      if (!disconnected && args[0] === 'two' && args[2]) {
        disconnected = true;
        rows.splice(rows.findIndex(item => item.id === args[2]), 1);
        throw Error('client.mail.unavailable');
      }
      return read(...args);
    });
    await store.refresh();
    store.setVisibleRange(95, 99);
    await idle();
    for (let i = 0; i < 10 && store.snapshot().next; i++) { await store.more(); await idle(); }
    expect(store.snapshot()).toMatchObject({ error: '', partialAccountIds: [], total: 179, next: '' });
    expect(store.snapshot().messages.map(item => item.id)).toEqual(rows.map(item => item.id));
  });

  it('orders a new item below the first page and reuses a complete account with opaque IDs', async () => {
    const { store, messages, idle } = seeded(true);
    const read = messages.getMockImplementation()!;
    const change = { ...row(106), id: 'opaque-id' };
    messages.mockImplementation(async (...args) => args[0] === 'two'
      ? { messages: [change], total: 1, source, next: '' } : read(...args));
    await store.refresh();
    const adjacent = () => store.snapshot().messages.slice(36, 39).map(item => item.id);
    expect(adjacent()).toEqual(['1.107', 'opaque-id', '1.105']);
    messages.mockClear();
    store.setVisibleRange(53, 58);
    await idle();
    expect(messages.mock.calls.map(([id]) => id)).toEqual(['one']);
    expect(adjacent()).toEqual(['1.107', 'opaque-id', '1.105']);
  });

  it('retains every cached row while an unavailable account is retried beside a new arrival', async () => {
    const { store, messages, rows } = seeded(true);
    const read = messages.getMockImplementation()!;
    let failed = true;
    messages.mockImplementation(async (...args) => {
      if (args[0] === 'two' && failed) throw Error('client.mail.unavailable');
      return read(...args);
    });
    rows.unshift(row(181));
    await store.refresh();
    expect(store.snapshot()).toMatchObject({ partialAccountIds: ['two'], total: null, next: '' });
    const expected = rows.slice(0, 121).map(item => item.id);
    expect(store.snapshot().messages.map(item => item.id)).toEqual(expected);
    messages.mockClear();
    failed = false;
    expect(await store.retryInboxes()).toBe(true);
    expect(messages.mock.calls.map(([id]) => id)).toEqual(['two']);
    expect(store.snapshot()).toMatchObject({ partialAccountIds: [], total: 181, next: 'more' });
    expect(store.snapshot().messages.map(item => item.id)).toEqual(expected);
  });

  it('recovers an interrupted deep jump without replaying either stream or losing the cached tail', async () => {
    const { store, messages, rows, idle } = seeded(true);
    const read = messages.getMockImplementation()!;
    let failed = true;
    messages.mockImplementation(async (...args) => {
      if (args[0] === 'two' && args[2] && failed) throw Error('client.mail.unavailable');
      return read(...args);
    });
    await store.refresh();
    store.setVisibleRange(95, 99);
    await idle();
    expect(store.snapshot()).toMatchObject({ partialAccountIds: ['two'], total: null, next: '' });
    expect(store.snapshot().messages).toHaveLength(120);
    failed = false;
    messages.mockClear();
    await store.retryInboxes();
    await idle();
    expect(messages.mock.calls.map(([id, , before]) => [id, before])).toEqual([['two', '1.94']]);
    expect(store.snapshot().messages.map(item => item.id)).toEqual(rows.slice(0, 120).map(item => item.id));
    expect(store.snapshot()).toMatchObject({ partialAccountIds: [], total: 180, next: 'more' });
  });

  it.each([false, true])('removes stale accounts outside the first merged page (empty=%s)', async empty => {
    const { store, storage, messages, scope } = seeded(true);
    const read = messages.getMockImplementation()!;
    messages.mockImplementation(async (...args) => {
      if (args[0] === 'one') return read(...args);
      return { messages: empty ? [] : [row(1, 2)], total: empty ? 0 : 1, source, next: '' };
    });
    await store.refresh();
    expect(store.snapshot().messages).toHaveLength(60);
    expect(store.snapshot().messages.every(item => item.accountId === 'one')).toBe(true);
    const saved = new MailboxCache(storage);
    await saved.restore();
    expect(saved.view(scope)?.messages.every(item => item.accountId === 'one')).toBe(true);
  });
});
