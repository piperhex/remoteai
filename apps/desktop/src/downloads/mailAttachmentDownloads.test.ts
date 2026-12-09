// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, expect, it, vi } from 'vitest';
import { bindMailDownloads, enqueueMailAttachment, type MailDownloadSession }
  from '../../../../shared/downloads/mailAttachments';
import { managedDownloadHandler } from '../../../../shared/downloads/managedTasks';
import { downloadManager } from '../../../../shared/downloads/manager';
import { locateMail } from '../../../../shared/mailbox/client';
import { MAIL_ATTACHMENT_LIMITS } from '../../../../shared/mailbox/attachments';
import { mailAttachmentFilename } from '../../../../shared/mailbox/attachmentName';
import type { DownloadTask } from '../../../../shared/downloads/types';

const storage = vi.hoisted(() => ({ reset: vi.fn(), write: vi.fn() }));
vi.mock('../../../../shared/downloads/storage', () => ({
  listDownloads: async () => [], storeDownload: vi.fn(), deleteDownload: vi.fn(),
  resetDownload: storage.reset, storeChunk: storage.write,
}));
const message = locateMail({ id: '9.3', subject: '', date: '', from: '', replyTo: '', unread: false, body: '' },
  'account1', '附件');
const file = { id: '2.1', name: 'CON.pdf', contentType: 'application/pdf' };
const identity = 'alice';
const task: DownloadTask = {
  id: 'download', source: { owner: identity, deviceId: 'mailbox', deviceName: '', path: 'file', scope: 'computer' },
  mailAttachment: { accountId: 'account1', folderId: 'INBOX', id: '9.3', partId: '2.1', identity },
  name: 'file', status: 'paused', received: 0, size: 0, createdAt: 0, message: '',
};
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); });

it('keeps the extension of long Unicode names and produces portable filenames', () => {
  const file = mailAttachmentFilename('../文件/' + '采购明细'.repeat(40) + '.xlsx');
  expect(new TextEncoder().encode(file).length).toBeLessThanOrEqual(255);
  expect(file).toMatch(/^采.+\.xlsx$/u);
  expect(mailAttachmentFilename('LPT¹.pdf')).toBe('_LPT¹.pdf');
  expect(mailAttachmentFilename('..')).toBe('attachment');
});

it('queues once, persists only the mail location and writes bounded, byte-identical blocks', async () => {
  vi.stubGlobal('Blob', NodeBlob);
  const bytes = Uint8Array.from({ length: 650_143 }, (_, i) => i % 237);
  const transfer = vi.fn<MailDownloadSession['transfer']>(async (_path, _signal, consume) =>
    consume(new Response(bytes, { headers: { 'content-length': String(bytes.length),
      'content-type': 'application/octet-stream' } })));
  const disconnect = bindMailDownloads({ owner: identity, identity, transfer });
  try {
    await Promise.all([enqueueMailAttachment(identity, message, file), enqueueMailAttachment(identity, message, file)]);
    await vi.waitFor(() => expect(downloadManager.snapshot().at(-1)?.status).toBe('ready'));
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(transfer.mock.calls[0][0]).toBe('/api/mailbox/accounts/account1/messages/9.3/attachments/2.1?folder='
      + encodeURIComponent(message.folderId));
    expect(downloadManager.snapshot().at(-1)).toMatchObject({ name: '_CON.pdf', size: bytes.length,
      mailAttachment: { identity, id: message.id, accountId: 'account1', folderId: '附件', partId: file.id } });
    const chunks = storage.write.mock.calls.map(([, offset, data]) => ({ offset, blob: data as Blob }));
    expect(chunks.map(chunk => chunk.offset)).toEqual([0, 262144, 524288]);
    expect(new Uint8Array(await new Blob(chunks.map(chunk => chunk.blob)).arrayBuffer())).toEqual(bytes);
  } finally { disconnect(); }
  await expect(enqueueMailAttachment('bob', message, file)).rejects.toThrow('client.mail.signIn');
});

it.each([[4, 12, 'client.mail.attachmentDownloadFailed'], [0, MAIL_ATTACHMENT_LIMITS.downloadBytes + 1,
  'client.mail.attachmentTooLarge']])('rejects incomplete or oversized responses', async (actual, size, error) => {
  const disconnect = bindMailDownloads({ owner: identity, identity, transfer: async (_path, _signal, consume) =>
    consume(new Response(new Uint8Array(Number(actual)), { headers: { 'Content-Length': String(size),
      'Content-Type': 'application/octet-stream' } })) });
  try {
    await expect(managedDownloadHandler(task)!.run({ task, signal: new AbortController().signal, update: vi.fn() }))
      .rejects.toThrow(String(error));
  } finally { disconnect(); }
});

it('rejects an HTML sign-in page returned as a successful response', async () => {
  const disconnect = bindMailDownloads({ owner: identity, identity, transfer: async (_path, _signal, consume) =>
    consume(new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } })) });
  try {
    await expect(managedDownloadHandler(task)!.run({ task, signal: new AbortController().signal, update: vi.fn() }))
      .rejects.toThrow('client.mail.attachmentDownloadFailed');
    expect(storage.write).not.toHaveBeenCalled();
  } finally { disconnect(); }
});
