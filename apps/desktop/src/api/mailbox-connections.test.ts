import { describe, expect, it, vi } from 'vitest';
import { createMailboxClient, DEFAULT_MAIL_SERVERS, type MailAccount } from '../../../../shared/mailbox/client';
import { mailProviderCatalog } from '../../../../shared/mailbox/providers';
import { MailboxStore } from '../../../../shared/mailbox/store';

const account: MailAccount = { id: '1', email: 'user@example.test', provider: 'other' };
const servers = { ...DEFAULT_MAIL_SERVERS, imapHost: 'imap.example.test', smtpHost: 'smtp.example.test' };

function connection(methods?: Record<string, string[]>) {
  const request = vi.fn().mockImplementation(async (path: string, method: string) => {
    if (path.endsWith('/providers')) return { providers: ['qq', 'gmail', 'outlook'], methods };
    if (path.split('?')[0].endsWith('/accounts')) return method === 'POST' ? account : { accounts: [] };
    throw Error('Unexpected request ' + path);
  });
  const client = createMailboxClient(request);
  return { request, store: new MailboxStore(client, vi.fn()) };
}

describe('mailbox connection methods', () => {
  it('offers legacy methods on older servers and requires explicit support for custom servers', () => {
    expect(mailProviderCatalog({ providers: ['gmail', 'other', 'qq', 'unknown'] })).toEqual({
      providers: ['gmail', 'qq'], providerMethods: { gmail: ['oauth'], qq: ['appPassword'] },
    });
    expect(mailProviderCatalog({ providers: ['outlook', 'qq', 'gmail'], methods: {
      gmail: ['unknown', 'appPassword', 'oauth'], outlook: [], other: ['oauth', 'appPassword'],
    } })).toEqual({ providers: ['qq', 'gmail', 'other'],
      providerMethods: { gmail: ['oauth', 'appPassword'], qq: ['appPassword'], other: ['appPassword'] } });
  });

  it('connects Gmail with only an advertised app password, preserving the old QQ request format', async () => {
    const { request, store } = connection({ gmail: ['appPassword'] });
    await store.refresh();
    expect(await store.connect('gmail', account.email, 'wrong', 'appPassword')).toBe(false);
    expect(store.snapshot().error).toBe('client.mail.invalid');
    expect(await store.connect('gmail', account.email, '', 'oauth')).toBe(false);
    expect(await store.connect('gmail', account.email, 'abcd efgh\u00a0ijkl\u202fmnop', 'appPassword')).toBe(true);
    expect(request).toHaveBeenCalledWith('/api/mailbox/accounts', 'POST', {
      provider: 'gmail', email: account.email, authorizationCode: 'abcdefghijklmnop', authMethod: 'appPassword',
    });
    expect(await store.connect('qq', account.email, ' qq-code ')).toBe(true);
    expect(request).toHaveBeenCalledWith('/api/mailbox/accounts', 'POST', {
      provider: 'qq', email: account.email, authorizationCode: 'qq-code',
    });
  });

  it('sends custom servers only for the custom account and keeps password spaces intact', async () => {
    const { store, request } = connection({ other: ['appPassword'] });
    await store.refresh();
    expect(request).toHaveBeenCalledWith('/api/mailbox/accounts?include=other', 'GET');
    const options = { servers: { ...servers, smtpHost: ' smtp.example.test ', smtpPort: 587, imapPort: 143 } };
    expect(await store.connect('other', account.email, ' pass ', options)).toBe(true);
    expect(request).toHaveBeenCalledWith('/api/mailbox/accounts', 'POST', { provider: 'other', email: account.email,
      authorizationCode: ' pass ', authMethod: 'appPassword', servers: { ...servers, smtpPort: 587, imapPort: 143 } });
    for (const invalid of [{ imapPort: 25 }, { smtpHost: 'https://smtp.example.test' }, { smtpPort: 25 }]) {
      expect(await store.connect('other', account.email, 'code', { servers: { ...servers, ...invalid } })).toBe(false);
      expect(store.snapshot().error).toBe('client.mail.invalid');
    }
    expect(await store.connect('other', account.email, 'code')).toBe(false);
    expect(request.mock.calls.filter(([, method]) => method === 'POST')).toHaveLength(1);
    const legacy = connection();
    await legacy.store.refresh();
    expect(legacy.request).toHaveBeenCalledWith('/api/mailbox/accounts', 'GET');
    expect(await legacy.store.connect('other', account.email, 'code', options)).toBe(false);
  });
});
