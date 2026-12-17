import { beforeEach, expect, it, vi } from 'vitest';
import { createMailboxClient } from '../../../../shared/mailbox/client';
import { invoke } from '../../../../shared/platform/localBackend';
import { desktopMailRequest } from './mailboxTransport';

vi.mock('../../../../shared/platform/localBackend', () => ({ invoke: vi.fn(), isHostedWebApp: false }));

const identity = { baseUrl: 'https://mail.example.test', userId: 'one' };
const client = createMailboxClient(desktopMailRequest(identity));
beforeEach(() => { vi.mocked(invoke).mockReset(); });

it('preserves the original folders request and only opts in to supported quick counts', async () => {
  const folders = [{ id: 'INBOX', name: 'INBOX' }];
  vi.mocked(invoke).mockResolvedValueOnce({ providers: [] })
    .mockResolvedValueOnce({ folders })
    .mockResolvedValueOnce({ providers: [], features: { deferredFolderCounts: true } })
    .mockResolvedValueOnce({ folders, countsPending: true });
  expect((await client.providers()).features.deferredFolderCounts).toBeUndefined();
  expect(await client.folders('one')).toEqual(folders);
  expect((await client.providers()).features.deferredFolderCounts).toBe(true);
  expect(await client.folderListing('one')).toEqual({ folders, countsPending: true });
  const paths = vi.mocked(invoke).mock.calls.map(([, args]) => (args!.request as { path: string }).path);
  expect(paths).toEqual(['/api/mailbox/providers', '/api/mailbox/accounts/one/folders',
    '/api/mailbox/providers', '/api/mailbox/accounts/one/folders?counts=quick']);
});

it('cancels a preview in the native transport, ignoring a late reply', async () => {
  const controller = new AbortController();
  let finish!: (data: unknown) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(done => { finish = done; })).mockResolvedValue(undefined);
  const pending = client.preview('account', 'INBOX', '1.2', controller.signal);
  const { operationId } = vi.mocked(invoke).mock.calls[0][1]!.request as { operationId: string };
  expect(invoke).toHaveBeenCalledWith('cloud_mailbox', {
    identity, request: { method: 'GET', path: '/api/mailbox/accounts/account/messages/1.2/preview?folder=INBOX',
      operationId: expect.any(String) },
  }, { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenNthCalledWith(2, 'cloud_cancel_mail_read', { identity, operationId });
  finish({ id: '1.2' });
  await expect(client.preview('account', 'INBOX', '1.3', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('removes the cancel listener after a preview and leaves explicit read receipts unchanged', async () => {
  const controller = new AbortController();
  vi.mocked(invoke).mockResolvedValue({ id: '1.2' });
  await client.preview('account', 'INBOX', '1.2', controller.signal);
  controller.abort();
  await client.markRead('account', 'INBOX', '1.2');
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith('cloud_mailbox', {
    identity, request: { method: 'POST', path: '/api/mailbox/accounts/account/messages/1.2/read?folder=INBOX', body: {} },
  });
});
