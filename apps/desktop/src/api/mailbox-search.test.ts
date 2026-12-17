import { describe, expect, it, vi } from 'vitest';
import { createMailboxClient, type MailAccount, type MailPage } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';

const accounts: MailAccount[] = ['one', 'two'].map(id => ({ id, provider: 'qq', email: id + '@example.test' }));
function page(id: string, total: number, next = ''): MailPage {
  return { messages: [{ id, date: '', from: '', subject: id, unread: false }], next, total };
}
function setup() {
  const client = createMailboxClient(vi.fn());
  vi.spyOn(client, 'providers').mockResolvedValue({
    providerMethods: { qq: ['appPassword'] }, providers: ['qq'], features: { search: true, richText: true },
  });
  vi.spyOn(client, 'accounts').mockResolvedValue(accounts);
  vi.spyOn(client, 'folders').mockResolvedValue([{ id: 'INBOX', name: 'Inbox' }]);
  const messages = vi.spyOn(client, 'messages').mockResolvedValue(page('first', 55, 'next'));
  const store = new MailboxStore(client, vi.fn());
  return { client, messages, store };
}

describe('mail search and paging', () => {
  it('keeps folder totals with their account, including empty and uncounted folders', async () => {
    const { client, store } = setup();
    vi.mocked(client.folders).mockImplementation(async accountId => [
      { id: 'INBOX', name: 'Inbox' },
      { id: 'Drafts', name: 'Drafts', total: accountId === 'one' ? 0 : 17 },
      { id: 'Archive', name: 'Archive' },
    ]);
    await store.refresh();
    expect(store.snapshot().folders.map(folder => folder.total)).toEqual([55, 0, undefined]);
    await store.selectAccount('two');
    expect(store.snapshot().folders.map(folder => folder.total)).toEqual([55, 17, undefined]);
  });

  it('preserves folder discovery if a search is submitted while opening an account', async () => {
    const { client, store } = setup();
    let finish!: () => void;
    const pending = new Promise<void>(done => { finish = done; });
    vi.mocked(client.folders).mockImplementationOnce(async () => {
      await pending;
      return [{ id: 'INBOX', name: 'Inbox', total: 103 }, { id: 'Sent', name: 'Sent' }];
    });
    const opening = store.refresh();
    await vi.waitFor(() => expect(client.folders).toHaveBeenCalledOnce());
    expect(await opening).toBe(true);
    expect(await store.search('early')).toBe(true);
    expect(store.snapshot()).toMatchObject({ folderId: 'INBOX', query: 'early', total: 55, busy: false });
    finish();
    await vi.waitFor(() => expect(store.snapshot().folders.map(row => row.id)).toEqual(['INBOX', 'Sent']));
    expect(store.snapshot().folders[0].total).toBe(103);
    expect(store.snapshot()).toMatchObject({ folderId: 'INBOX', query: 'early', total: 55 });
  });

  it('searches the entire folder, sends optional HTML, and detects legacy capabilities', async () => {
    const request = vi.fn().mockResolvedValue({ providers: ['qq'] });
    const client = createMailboxClient(request);
    expect((await client.providers()).features).toEqual({ search: false, richText: false });
    request.mockResolvedValueOnce({ messages: [], next: '' });
    await client.messages('id', 'Work & clients', 'cursor', { query: 'week & month' });
    expect(request).toHaveBeenLastCalledWith(
      '/api/mailbox/accounts/id/messages?folder=Work%20%26%20clients&before=cursor&q=week%20%26%20month', 'GET');
    const draft = { to: 'test@example.org', subject: '', body: 'hello', html: '<strong>hello</strong>' };
    await client.send('id', draft);
    expect(request).toHaveBeenLastCalledWith('/api/mailbox/accounts/id/send', 'POST', draft);
  });

  it('retains a search through paging, deduplicates overlapping results and clears it on a scope change', async () => {
    const { store, messages } = setup();
    await store.refresh();
    expect(store.snapshot().total).toBe(55);
    expect(store.snapshot().folders[0].total).toBe(55);
    messages.mockResolvedValueOnce(page('match', 2, 'second')).mockResolvedValueOnce({
      messages: [...page('match', 2).messages, ...page('last', 2).messages], next: '', total: 2,
    });
    await store.search(' quarterly ');
    expect(store.snapshot().folders[0].total).toBe(55);
    await store.more();
    expect(messages).toHaveBeenLastCalledWith('one', 'INBOX', 'second', { query: 'quarterly' });
    expect(store.snapshot().messages.map(row => row.id)).toEqual(['match', 'last']);
    expect(store.snapshot()).toMatchObject({ total: 2, next: '' });
    await store.selectAccount('two');
    expect(store.snapshot().query).toBe('');
  });

  it('ignores stale searches and sums counts only when every merged inbox answered', async () => {
    const { store, messages } = setup();
    await store.refresh();
    let resolve!: (response: MailPage) => void;
    messages.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const previous = store.search('old');
    await store.search('new');
    resolve(page('old', 300));
    expect(await previous).toBe(false);
    expect(store.snapshot()).toMatchObject({ query: 'new', total: 55 });
    messages.mockResolvedValue(page('row', 1));
    await store.selectAllInboxes();
    expect(store.snapshot().total).toBe(2);
    messages.mockResolvedValueOnce(page('hit', 1)).mockRejectedValue(Error('client.mail.unavailable'));
    await store.search('agenda');
    expect(messages).toHaveBeenLastCalledWith('two', 'INBOX', '', { query: 'agenda', order: 'date' });
    expect(store.snapshot()).toMatchObject({ total: null, partialAccountIds: ['two'] });
  });
});
