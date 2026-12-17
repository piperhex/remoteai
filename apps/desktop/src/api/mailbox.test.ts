import { describe, expect, it, vi } from 'vitest';
import {
  createMailboxClient, requireSecureMailServer, type MailAccount, type MailSummary,
} from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';
import { mailFolderLabel } from '../../../../shared/mailbox/folderLabel';
import { formatMailDate, mailSender } from '../../../../shared/mailbox/presentation';

const account: MailAccount = { id: 'account-1', provider: 'gmail', email: 'reader@example.test' };
const summary = { id: '5.2', subject: 'Review', from: 'sender@example.test', date: '', unread: true };
const second: MailAccount = { id: 'account-2', provider: 'qq', email: 'team@example.test' };
const dated = (id: string, time: number) => ({ ...summary, id, date: new Date(time * 1000).toISOString() });
const page = (messages: MailSummary[], next = '') => ({ messages, next });
function setup() {
  const client = createMailboxClient(vi.fn());
  Object.assign(client, {
    providers: vi.fn(async () => ({ providers: ['gmail'], providerMethods: { gmail: ['oauth'] } })),
    accounts: vi.fn(async () => [account]),
    folders: vi.fn(async () => [{ id: 'INBOX', name: 'Inbox' }]),
    messages: vi.fn(async () => ({ messages: [summary], next: '' })),
    message: vi.fn(async () => ({ ...summary, replyTo: summary.from, body: '<script>not executable</script>' })),
    start: vi.fn(async () => ({ id: 'oauth-1', url: 'https://accounts.google.com/o/oauth2/v2/auth' })),
    finish: vi.fn(async () => account), send: vi.fn(async () => undefined),
  });
  const openUrl = vi.fn(async () => undefined);
  return { client, openUrl, store: new MailboxStore(client, openUrl) };
}

describe('mailbox sessions', () => {
  it('confirms the selected identity before refreshing the account and respects the message read flag', async () => {
    const { client, store, openUrl } = setup();
    expect(await store.connect('gmail', account.email, '')).toBe(false);
    expect(store.snapshot().oauthPending).toBe(true);
    expect(openUrl).toHaveBeenCalledWith('https://accounts.google.com/o/oauth2/v2/auth');
    expect(client.accounts).not.toHaveBeenCalled();
    expect(await store.finishOAuth(' confirmation ')).toBe(true);
    expect(client.finish).toHaveBeenCalledWith('oauth-1', 'confirmation');
    expect(store.snapshot().accountId).toBe(account.id);
    await store.openMessage(summary.id);
    expect(store.snapshot().messages[0].unread).toBe(true);
  });
  it('rejects a foreign authorization URL', async () => {
    const { client, openUrl, store } = setup();
    vi.mocked(client.start).mockResolvedValue({ id: 'invalid', url: 'https://accounts.google.com.other.test/' });
    await store.connect('gmail', account.email, '');
    expect(store.snapshot().oauthPending).toBe(false);
    expect(openUrl).not.toHaveBeenCalled();
  });
  it('drops responses when the owning session unmounts', async () => {
    const { client, store, openUrl } = setup();
    let complete!: (grant: { id: string; url: string }) => void;
    vi.mocked(client.start).mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const pending = store.connect('gmail', account.email, '');
    store.dispose();
    complete({ id: 'grant', url: 'https://accounts.google.com/' });
    expect(await pending).toBe(false);
    expect(store.snapshot().authorizationUrl).toBe('');
    expect(openUrl).not.toHaveBeenCalled();
  });
  it('prevents duplicate sends while the first response is outstanding', async () => {
    const { client, store } = setup();
    await store.refresh();
    let complete!: () => void;
    vi.mocked(client.send).mockReturnValue(new Promise(resolve => { complete = resolve; }));
    const pending = store.send('dest@example.test', 'Hi', 'Message', '<original@example.test>');
    expect(await store.selectFolder('INBOX')).toBe(true);
    expect(await store.send('dest@example.test', 'Hi', 'Message')).toBe(false);
    complete();
    expect(await pending).toBe(true);
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(client.send).toHaveBeenCalledWith(account.id, {
      to: 'dest@example.test', subject: 'Hi', body: 'Message', inReplyTo: '<original@example.test>',
    });
  });
  it('releases the submit action after a failed send without retrying it automatically', async () => {
    const { client, store } = setup();
    await store.refresh();
    vi.mocked(client.send).mockRejectedValueOnce(Error('client.mail.sendFailed'));
    expect(await store.send(account.email, 'Hi', 'Message')).toBe(false);
    expect(store.snapshot()).toMatchObject({ sending: false, error: 'client.mail.sendFailed' });
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(await store.send(account.email, 'Hi', 'Message')).toBe(true);
  });
  it('protects mailbox credentials on remote connections', () => {
    expect(() => requireSecureMailServer('http://mail.example.test')).toThrow();
    expect(() => requireSecureMailServer('https://staff:pw@example.test')).toThrow();
    for (const origin of ['https://example.test', 'http://127.0.0.1:8080', 'http://[::1]']) {
      expect(() => requireSecureMailServer(origin)).not.toThrow();
    }
  });
  it('keeps the inbox usable while refreshing after delivery and ignores the superseded page', async () => {
    const { client, store } = setup();
    vi.mocked(client.folders).mockResolvedValue([{ id: 'INBOX', name: 'Inbox' }, { id: 'Sent', name: 'Sent' }]);
    await store.refresh();
    expect(await store.send(account.email, 'First', 'Message')).toBe(true);
    let finish!: (value: ReturnType<typeof page>) => void;
    vi.mocked(client.messages).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const refreshing = store.refreshMessages();
    expect(client.accounts).toHaveBeenCalledTimes(1);
    expect(client.folders).toHaveBeenCalledTimes(1);
    expect(await store.openMessage(summary.id)).toBe(true);
    expect(await store.send(account.email, 'Second', 'Another message')).toBe(true);
    expect(await store.selectFolder('Sent')).toBe(true);
    finish(page([dated('stale', 1)]));
    expect(await refreshing).toBe(false);
    expect(store.snapshot()).toMatchObject({ folderId: 'Sent', busy: false, message: null });
    expect(store.snapshot().messages.map(row => row.id)).toEqual([summary.id]);
  });
  it('keeps the latest reader when an earlier message arrives last', async () => {
    const { client, store } = setup();
    const newer = dated('5.3', 3);
    vi.mocked(client.messages).mockResolvedValue(page([summary, newer]));
    await store.refresh();
    let finish!: () => void;
    vi.mocked(client.message).mockImplementationOnce(async () => {
      await new Promise<void>(resolve => { finish = resolve; });
      return { ...summary, body: 'First', replyTo: '' };
    }).mockResolvedValueOnce({ ...newer, body: 'Second', replyTo: '' });
    const pending = store.openMessage(summary.id);
    expect(await store.openMessage(newer.id)).toBe(true);
    finish();
    expect(await pending).toBe(false);
    expect(store.snapshot().message?.id).toBe(newer.id);
  });
});

describe('combined inbox', () => {
  function twoAccounts() {
    const context = setup();
    vi.mocked(context.client.accounts).mockResolvedValue([account, second]);
    return context;
  }

  it('merges the first 30 globally and fetches only the stream whose buffered rows are exhausted', async () => {
    const { client, store } = twoAccounts();
    const newer = Array.from({ length: 60 }, (_, index) => dated(String(60 - index), 120 - index));
    const older = [dated('60', 90), { ...summary, id: 'no-date' }];
    const load = vi.mocked(client.messages).mockImplementation(async (id, folder, before, order) => {
      if (!order) return page([summary]);
      expect([folder, order]).toEqual(['INBOX', 'date']);
      if (id === second.id) return page(older);
      return before === '' ? page(newer.slice(0, 30), 'opaque.A') : page(newer.slice(30));
    });
    await store.refresh();
    expect(store.snapshot()).toMatchObject({ accountId: account.id, allInboxes: false });
    load.mockClear();
    await store.selectAllInboxes();
    expect(store.snapshot().messages.map(row => row.date)).toEqual(newer.slice(0, 30).map(row => row.date));
    expect(load).toHaveBeenCalledTimes(2);
    await store.more();
    const first60 = store.snapshot().messages;
    expect(first60).toHaveLength(60);
    expect(first60.slice(30, 32).map(row => [row.accountId, row.date])).toEqual([
      [account.id, newer[30].date], [second.id, older[0].date],
    ]);
    expect(load).toHaveBeenLastCalledWith(account.id, 'INBOX', 'opaque.A', 'date');
    await store.more();
    expect(store.snapshot().messages.map(row => row.id).slice(-2)).toEqual(['1', 'no-date']);
    expect(new Set(store.snapshot().messages.map(row => row.key)).size).toBe(62);
    expect(store.snapshot().next).toBe('');
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('routes reads, unread flags and replies to the right account for colliding UIDs', async () => {
    const { client, store } = twoAccounts();
    vi.mocked(client.message).mockResolvedValue({ ...summary, unread: false, body: 'Body', replyTo: summary.from });
    await store.refresh();
    await store.selectAllInboxes();
    const [firstRow, secondRow] = store.snapshot().messages;
    expect(firstRow.id).toBe(secondRow.id);
    expect(firstRow.key).not.toBe(secondRow.key);
    expect(await store.openMessage(summary.id)).toBe(false);
    await store.openMessage(secondRow);
    expect(client.message).toHaveBeenCalledWith(second.id, 'INBOX', summary.id);
    expect(store.snapshot().message).toMatchObject({ accountId: second.id, key: secondRow.key });
    expect(store.snapshot().messages.map(row => row.unread)).toEqual([true, false]);
    const reply = { to: summary.from, subject: 'Re: Review', body: 'Thank you' };
    await store.sendFrom(secondRow.accountId, reply);
    expect(client.send).toHaveBeenCalledWith(second.id, reply);
    store.closeMessage();
    await store.sendFrom(firstRow.accountId, { ...reply, subject: 'New thread' });
    expect(client.send).toHaveBeenLastCalledWith(account.id, { ...reply, subject: 'New thread' });
    expect(await store.sendFrom('disconnected', reply)).toBe(false);
    expect(client.send).toHaveBeenCalledTimes(2);
  });

  it('keeps available accounts readable and reinserts recovered newer mail in date order', async () => {
    const { client, store } = twoAccounts();
    const recent = dated('7.1', 300);
    let unavailable = true;
    const list = vi.mocked(client.messages).mockImplementation(async (id, _folder, _before, order) => {
      if (order && id === second.id && unavailable) throw Error('client.mail.unavailable');
      return page([id === second.id ? recent : summary]);
    });
    await store.refresh();
    await store.selectAllInboxes();
    expect(store.snapshot()).toMatchObject({ partialAccountIds: [second.id], error: '', next: '' });
    await store.openMessage(store.snapshot().messages[0]);
    store.closeMessage();
    list.mockClear();
    unavailable = false;
    await store.retryInboxes();
    expect(store.snapshot().messages.map(row => row.accountId)).toEqual([second.id, account.id]);
    expect(store.snapshot().partialAccountIds).toEqual([]);
    expect(list.mock.calls).toEqual([[second.id, 'INBOX', '', 'date']]);
  });

  it('restarts an invalid cursor on its owning account and drops obsolete UIDs', async () => {
    const { client, store } = twoAccounts();
    let recreated = false;
    const list = vi.mocked(client.messages).mockImplementation(async (id, _folder, before, order) => {
      if (!order || id === second.id) return page([dated('1.1', 10)]);
      if (before) throw new Error('client.mail.changed');
      return recreated ? page([dated('8.4', 80)]) : page([dated('7.4', 70)], 'cursor-before-reset');
    });
    await store.refresh();
    await store.selectAllInboxes();
    expect(store.snapshot().partialAccountIds).toEqual([account.id]);
    recreated = true;
    list.mockClear();
    await store.retryInboxes();
    expect(store.snapshot().messages.map(row => row.id)).toEqual(['8.4', '1.1']);
    expect(list.mock.calls).toEqual([[account.id, 'INBOX', '', 'date']]);
  });

  it('ignores delayed responses after switching scope and routes the same UID to its selected folder', async () => {
    const { client, store } = twoAccounts();
    let release!: (value: ReturnType<typeof page>) => void;
    vi.mocked(client.messages).mockImplementation(async (id, _folder, _before, order) =>
      order && id === second.id ? new Promise(resolve => { release = resolve; }) : page([summary]));
    vi.mocked(client.folders).mockResolvedValue([{ id: 'INBOX', name: 'Inbox' }, { id: 'Saved', name: 'Saved' }]);
    await store.refresh();
    const pending = store.selectAllInboxes();
    expect(await store.selectAccount(second.id)).toBe(true);
    const inboxKey = store.snapshot().messages[0].key;
    await store.selectFolder('Saved');
    release(page([dated('9.9', 99)]));
    expect(await pending).toBe(false);
    const row = store.snapshot().messages[0];
    expect(store.snapshot()).toMatchObject({ allInboxes: false, accountId: second.id, folderId: 'Saved', busy: false });
    expect(row.key).not.toBe(inboxKey);
    await store.openMessage(row);
    expect(client.message).toHaveBeenCalledWith(second.id, 'Saved', summary.id);
  });

  it('keeps the scope on refresh and returns to the remaining account after removal', async () => {
    const { client, store } = twoAccounts();
    await store.refresh();
    await store.selectAllInboxes();
    await store.refresh();
    expect(store.snapshot().allInboxes).toBe(true);
    expect(await store.disconnect()).toBe(false);
    vi.mocked(client.accounts).mockResolvedValue([account]);
    await store.disconnect(second.id);
    expect(store.snapshot()).toMatchObject({ allInboxes: false, accountId: account.id, folderId: 'INBOX' });
    expect(await store.selectAllInboxes()).toBe(false);
  });

  it('drops an unlinked stream before paging when the cached directory expires', async () => {
    const { client, store } = twoAccounts();
    vi.mocked(client.messages).mockImplementation(async id =>
      page(Array.from({ length: 30 }, (_, i) => dated(String(30 - i), 60 - i * 2 - Number(id === second.id)))));
    await store.refresh();
    await store.selectAllInboxes();
    expect(store.snapshot().messages.some(item => item.accountId === second.id)).toBe(true);
    vi.mocked(client.accounts).mockResolvedValue([account]);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 6 * 24 * 60 * 60 * 1000);
    try {
      await store.more();
      expect(store.snapshot()).toMatchObject({ allInboxes: false, accountId: account.id, next: '' });
      expect(store.snapshot().messages).toHaveLength(30);
      expect(store.snapshot().messages.every(item => item.accountId === account.id)).toBe(true);
    } finally { clock.mockRestore(); }
  });

  it('backfills a failed second page without duplicating UIDs or undoing reads in another inbox', async () => {
    const { client, store } = twoAccounts();
    const initial = Array.from({ length: 30 }, (_, i) => dated(String(100 - i), 100 - i));
    const oldest = dated('100', 5);
    const recovered = dated('70', 70);
    let unavailable = true;
    const list = vi.mocked(client.messages).mockImplementation(async (id, _folder, before) => {
      if (id === second.id) return page([oldest]);
      if (!before) return page(initial, 'next-page');
      if (unavailable) throw Error('client.mail.unavailable');
      return page([initial[29], recovered]);
    });
    vi.mocked(client.message).mockResolvedValue({ ...oldest, unread: false, body: '', replyTo: '' });
    await store.refresh();
    await store.selectAllInboxes();
    await store.more();
    expect(store.snapshot().messages).toHaveLength(31);
    expect(store.snapshot().partialAccountIds).toEqual([account.id]);
    await store.openMessage(store.snapshot().messages[30]);
    store.closeMessage();
    list.mockClear();
    unavailable = false;
    await store.retryInboxes();
    const rows = store.snapshot().messages;
    expect(rows).toHaveLength(32);
    expect(rows.slice(-2)).toMatchObject([{ id: recovered.id }, { accountId: second.id, unread: false }]);
    expect(list.mock.calls).toEqual([[account.id, 'INBOX', 'next-page', 'date']]);
  });

  it('keeps the reader closed after a late response and applies the confirmed read marker', async () => {
    const { client, store } = twoAccounts();
    const detail = { ...summary, unread: false, body: '', replyTo: '' };
    let release!: (value: typeof detail) => void;
    vi.mocked(client.message).mockReturnValue(new Promise(resolve => { release = resolve; }));
    await store.refresh();
    await store.selectAllInboxes();
    const pending = store.openMessage(store.snapshot().messages[0]);
    store.closeMessage();
    release(detail);
    expect(await pending).toBe(false);
    expect(store.snapshot().message).toBeNull();
    expect(store.snapshot().messages.map(row => row.unread)).toEqual([false, true]);
  });

  it('bounds simultaneous inbox requests and stops queued fetches when the user changes scope', async () => {
    const { client, store } = twoAccounts();
    const accounts = Array.from({ length: 12 }, (_, i) => ({ ...account, id: String(i) }));
    vi.mocked(client.accounts).mockResolvedValue(accounts);
    const release: Array<() => void> = [];
    vi.mocked(client.messages).mockImplementation(async (_id, _folder, _before, order) => {
      if (order) await new Promise<void>(resolve => release.push(resolve));
      return page([]);
    });
    await store.refresh();
    const pending = store.selectAllInboxes();
    expect(release).toHaveLength(4);
    await store.selectAccount(accounts[7].id);
    release.forEach(resolve => resolve());
    expect(await pending).toBe(false);
    expect(release).toHaveLength(4);
  });

  it('requests date order only for the merged stream and safely encodes opaque cursors', async () => {
    const request = vi.fn().mockResolvedValue(page([]));
    const client = createMailboxClient(request);
    await client.messages('a/b', 'INBOX', 'before+/==', 'date');
    await client.messages('a/b', 'Work & home', '');
    expect(request.mock.calls).toEqual([
      ['/api/mailbox/accounts/a%2Fb/messages?folder=INBOX&before=before%2B%2F%3D%3D&order=date', 'GET'],
      ['/api/mailbox/accounts/a%2Fb/messages?folder=Work%20%26%20home&before=', 'GET'],
    ]);
  });
});

describe('mailbox presentation', () => {
  it('localizes legacy QQ mailbox IDs without translating custom folder names', () => {
    const ids = ['iNbOx', 'Deleted Messages', 'Drafts', 'Junk', 'Sent Messages', '其他文件夹/QQ邮件订阅'];
    const folders = ids.map(id => Object.freeze({ id, name: id }));
    expect(folders.map(folder => mailFolderLabel(folder, 'qq', 'zh'))).toEqual([
      '收件箱', '已删除邮件', '草稿箱', '垃圾邮件', '已发送邮件', ids[5],
    ]);
    expect(mailFolderLabel({ id: 'Projects/Drafts', name: 'Projects/Drafts' }, 'qq', 'ja')).toBe('Projects/Drafts');
    expect(mailFolderLabel({ id: 'Drafts', name: 'Drafts' }, 'other', 'ru')).toBe('Drafts');
    expect(mailFolderLabel({ id: 'Sent Messages', name: 'Sent Messages', role: 'archive' }, 'qq', 'ru')).toBe('Архив');
  });

  it('formats a server-assigned role for each language without changing its IMAP path', () => {
    const folder = Object.freeze({ id: '[Gmail]/Corbeille', name: '[Gmail]/Corbeille', role: 'trash' });
    const locales = ['zh', 'en', 'ja', 'ru'] as const;
    expect(locales.map(locale => mailFolderLabel(folder, 'gmail', locale)))
      .toEqual(['已删除邮件', 'Trash', 'ゴミ箱', 'Корзина']);
    expect(mailFolderLabel({ ...folder, role: 'future' }, 'gmail', 'zh')).toBe(folder.name);
  });

  it('keeps names, addresses and avatar colours consistent in the inbox and reader', () => {
    const sender = mailSender('"林海" <lin@example.test>');
    expect(sender).toMatchObject({ name: '林海', address: 'lin@example.test', initial: '林' });
    expect(mailSender('<lin@example.test>')).toMatchObject({ name: 'lin@example.test', tone: sender.tone });
    expect(mailSender('设计团队')).toMatchObject({ name: '设计团队', address: '', initial: '设' });
  });

  it('uses the local calendar day in the list and keeps the full timestamp for the reader', () => {
    const today = new Date(2026, 0, 1, 15);
    const timestamp = new Date(2026, 0, 1, 8, 30).toISOString();
    const yesterday = new Date(2025, 11, 31, 23, 59).toISOString();
    expect(formatMailDate(timestamp, 'en-GB', 'compact', today)).toBe('08:30');
    expect(formatMailDate(yesterday, 'en-GB', 'compact', today)).toBe('31 Dec 2025');
    expect(formatMailDate(timestamp, 'en-GB', 'full', today)).toContain('2026');
    expect(formatMailDate(timestamp, 'en-GB', 'full', today)).toContain('08:30');
    expect(formatMailDate('invalid', 'zh-CN', 'compact', today)).toBe('');
  });
});
