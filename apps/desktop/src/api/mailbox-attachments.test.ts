import { afterEach, describe, expect, it, vi } from 'vitest';
import { canAttachMailFiles, formatMailAttachmentSize, MAIL_ATTACHMENT_LIMITS, mailAttachmentPath,
  validDraftAttachments } from '../../../../shared/mailbox/attachments';
import { createMailboxClient, locateMail, type MailDraft, type MailMessage } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';

const summary = { id: '1.3', subject: 'Design review', from: 'studio@example.test', date: '', unread: false };
const message: MailMessage = { ...summary, replyTo: '', body: 'Minutes' };
const metadata = { id: '2', name: 'Quarterly report.pdf', contentType: 'application/pdf', size: 6 };
const draft: MailDraft = { to: 'to@example.test', subject: '', body: '', attachments: [
  { name: '计划.csv', contentType: 'text/csv', dataBase64: 'YQBi' },
  { name: 'empty.txt', contentType: 'text/plain', dataBase64: '' },
] };
function setup() {
  const client = createMailboxClient(vi.fn());
  const features = { search: true, richText: true, attachments: false, templateLayout: false, templateVersion: 1 };
  vi.spyOn(client, 'providers').mockImplementation(async () =>
    ({ providers: ['qq'], providerMethods: { qq: ['appPassword'] }, features: { ...features } }));
  vi.spyOn(client, 'accounts').mockResolvedValue([{ id: 'a', provider: 'qq', email: 'a@example.test' }]);
  vi.spyOn(client, 'folders').mockResolvedValue([{ id: 'INBOX', name: 'Inbox' }]);
  vi.spyOn(client, 'messages').mockResolvedValue({ messages: [summary], next: '', total: 1 });
  const detail = vi.spyOn(client, 'message').mockResolvedValue(message);
  const send = vi.spyOn(client, 'send').mockResolvedValue(undefined);
  const store = new MailboxStore(client, vi.fn());
  return { features, store, detail, send };
}

describe('mail attachments', () => {
  afterEach(() => vi.restoreAllMocks());
  const refreshAfterCatalogExpiry = (store: MailboxStore) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 24 * 60 * 60 * 1000);
    return store.refresh();
  };
  it('encodes account, message, part and folder independently', () => {
    expect(mailAttachmentPath({ accountId: 'A/B', id: '3.89', folderId: 'Review & team' }, '2.1')).toBe(
      '/api/mailbox/accounts/A%2FB/messages/3.89/attachments/2.1?folder=Review%20%26%20team');
  });
  it('accepts the aggregate file and byte limits and rejects over-limit batches before sending', () => {
    const { count, sendBytes } = MAIL_ATTACHMENT_LIMITS;
    expect(canAttachMailFiles([{ size: sendBytes - 1 }, { size: 1 }])).toBe(true);
    expect(canAttachMailFiles([{ size: sendBytes }, { size: 1 }])).toBe(false);
    expect(canAttachMailFiles(Array.from({ length: count + 1 }, () => ({ size: 0 })))).toBe(false);
    expect(canAttachMailFiles([{ size: -1 }])).toBe(false);
    expect(validDraftAttachments(draft.attachments!)).toBe(true);
    expect(formatMailAttachmentSize(0)).toBe('0 B');
    expect(formatMailAttachmentSize(sendBytes)).toBe('12 MiB');
  });
  it('sends attachment-only mail when supported and keeps plain sends backwards compatible', async () => {
    const api = vi.fn().mockResolvedValue({});
    const client = createMailboxClient(api);
    await client.send('a', draft);
    expect(api).toHaveBeenCalledWith('/api/mailbox/accounts/a/send', 'POST', draft);
    await client.send('a', { ...draft, body: 'Text', attachments: [] });
    expect(api.mock.lastCall?.[2]).not.toHaveProperty('attachments');
    const { features, store, send } = setup();
    await store.refresh();
    expect(await store.sendFrom('a', draft)).toBe(false);
    expect(send).not.toHaveBeenCalled();
    features.attachments = true;
    await refreshAfterCatalogExpiry(store);
    expect(await store.sendFrom('a', draft)).toBe(true);
    expect(send).toHaveBeenCalledWith('a', draft);
  });
  it.each([{ files: [] }, { files: [metadata] }])('upgrades old cached attachment metadata once', async ({ files }) => {
    const { features, store, detail } = setup();
    await store.refresh();
    const row = locateMail(summary, 'a', 'INBOX');
    await store.openMessage(row);
    store.closeMessage();
    features.attachments = true;
    await refreshAfterCatalogExpiry(store);
    let finish!: (detail: MailMessage) => void;
    detail.mockReturnValueOnce(new Promise(done => { finish = done; }));
    expect(await store.openMessage(row)).toBe(true);
    expect(store.snapshot().message?.body).toBe('Minutes');
    expect(detail).toHaveBeenCalledTimes(2);
    finish({ ...message, attachments: files });
    await vi.waitFor(() => expect(store.snapshot().message?.attachments).toEqual(files));
    store.closeMessage();
    await store.openMessage(row);
    expect(detail).toHaveBeenCalledTimes(2);
  });
  it.each([false, true])('upgrades cached HTML including previously restored templates (%s)', async previousLayout => {
    const { features, store, detail } = setup();
    const row = locateMail(summary, 'a', 'INBOX');
    detail.mockResolvedValueOnce({ ...message, attachments: [], html: '<p>Badge</p>', templateLayout: previousLayout });
    await store.refresh();
    await store.openMessage(row);
    store.closeMessage();
    features.templateLayout = true;
    features.templateVersion = 2;
    await refreshAfterCatalogExpiry(store);
    let finish!: (updated: MailMessage) => void;
    detail.mockReturnValueOnce(new Promise(done => { finish = done; }));
    await store.openMessage(row);
    expect(store.snapshot().message?.html).toBe('<p>Badge</p>');
    const html = '<img src="https://assets.example.test/badge.png">';
    finish({ ...message, html, templateLayout: true, templateVersion: 2 });
    await vi.waitFor(() => expect(store.snapshot().message?.html).toBe(html));
    store.closeMessage();
    await store.openMessage(row);
    expect(detail).toHaveBeenCalledTimes(2);
  });
  it.each([undefined, '<img alt="Workshop" src="https://example.test/workshop.png">'])(
    'rechecks a cached plain alternative once when MIME selection improves', async html => {
      const { features, store, detail } = setup();
      const row = locateMail(summary, 'a', 'INBOX');
      detail.mockResolvedValue({ ...message, body: '[image: Workshop]', attachments: [] });
      await store.refresh();
      await store.openMessage(row);
      store.closeMessage();
      features.templateLayout = true;
      features.templateVersion = 3;
      await refreshAfterCatalogExpiry(store);
      detail.mockResolvedValue({ ...message, html, templateLayout: !!html, templateVersion: 3, attachments: [] });
      await store.openMessage(row);
      await vi.waitFor(() => expect(store.snapshot().message?.templateVersion).toBe(3));
      expect(store.snapshot().message?.html).toBe(html);
      store.closeMessage();
      await store.openMessage(row);
      expect(detail).toHaveBeenCalledTimes(2);
    });
});
