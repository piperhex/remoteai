import { expect, it, vi } from 'vitest';
import { invoke } from '../../../../shared/platform/localBackend';
import { fetchDesktopMailAttachment } from './useDesktopMailDownloads';

vi.mock('../../../../shared/platform/localBackend', () => ({ invoke: vi.fn(), isHostedWebApp: false }));
vi.mock('../../../../shared/downloads/mailAttachments', () => ({ bindMailDownloads: vi.fn() }));
vi.mock('./useDesktopDownloads', () => ({ authenticatedDownloadOwner: vi.fn() }));

it('cancels a pending native transfer with the same account and operation identifier, even if it replies late', async () => {
  const identity = { baseUrl: 'https://test.invalid', userId: 'alice' };
  const path = '/api/mailbox/accounts/a/messages/1.2/attachments/2';
  const controller = new AbortController();
  let resolve!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(done => { resolve = done; })).mockResolvedValue(undefined);
  const pending = fetchDesktopMailAttachment(identity, path, controller.signal);
  const start = vi.mocked(invoke).mock.calls[0];
  const operationId = (start[1]?.request as { operationId: string }).operationId;
  expect(start).toEqual(['cloud_mailbox', { identity, request: { path, method: 'GET', operationId } },
    { signal: controller.signal }]);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenNthCalledWith(2, 'cloud_cancel_mail_attachment', { identity, operationId });
  resolve({ size: 0, dataBase64: '' });
  await expect(fetchDesktopMailAttachment(identity, path, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(invoke).toHaveBeenCalledTimes(2);
});

it('preserves the size error returned as a string by the Tauri bridge', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('client.mail.attachmentTooLarge');
  const identity = { baseUrl: 'https://test.invalid', userId: 'alice' };
  await expect(fetchDesktopMailAttachment(identity, '/file', new AbortController().signal))
    .rejects.toThrow('client.mail.attachmentTooLarge');
});
