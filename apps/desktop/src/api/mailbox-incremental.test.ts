import { expect, it, vi } from 'vitest';
import { createMailboxClient, type MailPage } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';

const tag = 'ab'.repeat(16);
const row = (id: string) => ({ id, from: 'a@example.test', subject: id, date: '', unread: true });
const full = { source: tag, total: 3, next: '', messages: ['4.3', '4.2', '4.1'].map(row) };
const delta = { source: tag, total: 3, next: '', messages: [row('4.4'), { id: '4.3', unread: false },
  { id: '4.1', unread: true }] };

it('applies arrivals, removals and read flags to the same folder without fetching old summaries', async () => {
  const list = vi.fn().mockResolvedValueOnce(full).mockResolvedValueOnce(delta);
  const request = vi.fn(async (path: string) => {
    if (path.endsWith('/providers')) return { providers: ['qq'], features: { incrementalList: true } };
    if (path.endsWith('/accounts')) return { accounts: [{ id: 'a', provider: 'qq', email: 'a@example.test' }] };
    if (path.endsWith('/folders')) return { folders: [{ id: 'INBOX', name: 'Inbox' }] };
    return list(path);
  });
  const store = new MailboxStore(createMailboxClient(request), vi.fn());
  await store.refresh();
  await store.refreshMessages();
  expect(list).toHaveBeenCalledTimes(2);
  expect(list.mock.calls[0][0]).not.toContain('known=');
  expect(list.mock.calls[1][0]).toContain('&source=' + tag + '&known=4.3,2,1');
  expect(store.snapshot().messages.map(item => [item.subject, item.unread])).toEqual([
    ['4.4', true], ['4.3', false], ['4.1', true],
  ]);
});

it('fetches addresses once for old rows while keeping references for known empty recipient lists', async () => {
  const to = [{ name: 'Jane', email: 'jane@example.test' }];
  const old = { ...full, messages: [row('4.3'), { ...row('4.2'), to: [] }, { ...row('4.1'), to }] };
  const upgraded = { ...full, messages: [{ ...row('4.3'), to }, { id: '4.2', unread: true }, { id: '4.1', unread: true }] };
  const list = vi.fn().mockResolvedValueOnce(old).mockResolvedValue(upgraded);
  const store = new MailboxStore(createMailboxClient(vi.fn(async (path: string) => {
    if (path.endsWith('/providers')) return { providers: ['qq'], features: { incrementalList: true, messageRecipients: true } };
    if (path.endsWith('/accounts')) return { accounts: [{ id: 'a', provider: 'qq', email: 'a@example.test' }] };
    if (path.endsWith('/folders')) return { folders: [{ id: 'INBOX', name: 'Inbox' }] };
    return list(path);
  })), vi.fn());
  await store.refresh();
  await store.refreshMessages();
  expect(list.mock.calls[1][0]).toContain('&known=4.2,1');
  expect(store.snapshot().messages.map(item => item.to)).toEqual([to, [], to]);
  await store.refreshMessages();
  expect(list.mock.calls[2][0]).toContain('&known=4.3,2,1');
});

it('uses full rows from legacy or rebound mailboxes and rejects unmatched references', async () => {
  const request = vi.fn().mockResolvedValueOnce({ ...full, source: undefined })
    .mockResolvedValueOnce({ ...full, source: 'cd'.repeat(16), messages: [{ ...row('4.3'), subject: 'New source' }] })
    .mockResolvedValueOnce({ source: tag, messages: [{ id: '4.9', unread: false }] });
  const client = createMailboxClient(request);
  const known = [{ ...row('4.3'), source: tag }];
  const first: MailPage = await client.messages('a', 'INBOX', '');
  expect(first.messages).toEqual(full.messages);
  expect((await client.messages('a', 'INBOX', '', { known })).messages[0].subject).toBe('New source');
  await expect(client.messages('a', 'INBOX', '', { known })).rejects.toThrow('client.mail.changed');
});

it('merges per-account references in date order when both mailboxes share the same UID', async () => {
  let updated = false;
  const calls: string[] = [];
  const client = createMailboxClient(vi.fn().mockImplementation(async (path: string) => {
    const url = new URL(path, 'https://example.test');
    if (url.pathname.endsWith('/providers')) return { providers: ['qq'], features: { incrementalList: true } };
    if (url.pathname.endsWith('/accounts')) return { accounts: ['a', 'b'].map(id =>
      ({ id, email: id + '@example.test', provider: 'qq' })) };
    if (url.pathname.endsWith('/folders')) return { folders: [{ id: 'INBOX', name: 'Inbox' }] };
    const account = url.pathname.split('/')[4];
    const original = { ...row('1.1'), subject: account, date: '2026-12-01' };
    if (!updated) return { source: tag, next: '', total: 1, messages: [original] };
    calls.push(account + ':' + url.searchParams.get('known'));
    return { source: tag, next: '', total: account === 'a' ? 2 : 1, messages: [
      ...(account === 'a' ? [{ ...row('1.2'), date: '2026-12-02' }] : []),
      { id: '1.1', unread: account === 'a' },
    ] };
  }));
  const store = new MailboxStore(client, vi.fn());
  await store.refresh();
  await store.selectAllInboxes();
  updated = true;
  await store.refreshMessages();
  expect(calls.sort()).toEqual(['a:1.1', 'b:1.1']);
  expect(store.snapshot().messages.map(msg => [msg.subject, msg.unread])).toEqual([
    ['1.2', true], ['a', true], ['b', false],
  ]);
});
