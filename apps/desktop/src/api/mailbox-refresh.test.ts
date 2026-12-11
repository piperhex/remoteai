import { afterEach, expect, it, vi } from 'vitest';
import { createMailboxClient } from '../../../../shared/mailbox/client';
import { InboxUnread, type InboxStatus } from '../../../../shared/mailbox/inboxUnread';
import { MailRefreshInterval } from '../../../../shared/mailbox/refreshInterval';
import { MailboxSession } from '../../../../shared/mailbox/useMailboxSession';

afterEach(() => { vi.useRealTimers(); });

it('reschedules immediately after saving and ignores an older unread response', async () => {
  vi.useFakeTimers();
  let finish!: (status: InboxStatus) => void;
  const unread = new InboxUnread(() => new Promise(resolve => { finish = resolve; }),
    async refreshSeconds => ({ refreshSeconds }));
  const tick = vi.fn();
  const stop = unread.interval.schedule(tick);
  const unsubscribe = unread.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(9999);
  expect(tick).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(tick).toHaveBeenCalledTimes(1);
  const pending = unread.refresh();
  await unread.interval.save(23);
  finish({ counts: {}, refreshSeconds: 10 });
  await pending;
  await vi.advanceTimersByTimeAsync(22999);
  expect(tick).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(tick).toHaveBeenCalledTimes(2);
  stop(); unsubscribe();
  await vi.advanceTimersByTimeAsync(23000);
  expect(tick).toHaveBeenCalledTimes(2);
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
