import { describe, expect, it, vi } from 'vitest';
import { createMailboxClient, requireSecureMailServer, type MailAccount } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';
import { formatMailDate, mailSender } from '../../../../shared/mailbox/presentation';

const account: MailAccount = { id: 'account-1', provider: 'gmail', email: 'reader@example.test' };
const summary = { id: '5.2', subject: 'Review', from: 'sender@example.test', date: '', unread: true };
function setup() {
  const client = createMailboxClient(vi.fn());
  Object.assign(client, {
    providers: vi.fn(async () => ['gmail']), accounts: vi.fn(async () => [account]),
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
    expect(await store.send('dest@example.test', 'Hi', 'Message')).toBe(false);
    complete();
    expect(await pending).toBe(true);
    expect(client.send).toHaveBeenCalledTimes(1);
    expect(client.send).toHaveBeenCalledWith(account.id, {
      to: 'dest@example.test', subject: 'Hi', body: 'Message', inReplyTo: '<original@example.test>',
    });
  });
  it('protects mailbox credentials on remote connections', () => {
    expect(() => requireSecureMailServer('http://mail.example.test')).toThrow();
    expect(() => requireSecureMailServer('https://staff:pw@example.test')).toThrow();
    for (const origin of ['https://example.test', 'http://127.0.0.1:8080', 'http://[::1]']) {
      expect(() => requireSecureMailServer(origin)).not.toThrow();
    }
  });
});

describe('mailbox presentation', () => {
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
