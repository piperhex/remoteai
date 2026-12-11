import { expect, it, vi } from 'vitest';
import { createMailboxClient, type MailMessage, type MailSummary } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';
import type { MailboxCacheStorage } from '../../../../shared/mailbox/cache';

function gate() {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  return { release, pending };
}

const rows: MailSummary[] = Array.from({ length: 6 }, (_, index) => ({
  id: '1.' + (index + 1), from: 'sender@example.test', subject: 'Message ' + index, date: '', unread: true,
}));
const body = (id: string): MailMessage => ({ ...rows.find(row => row.id === id)!, body: id, replyTo: '' });

function setup(storage?: MailboxCacheStorage) {
  const client = createMailboxClient(vi.fn());
  vi.spyOn(client, 'providers').mockResolvedValue({
    features: { search: true, richText: true, messagePreview: true }, providers: ['qq'], providerMethods: {},
  });
  vi.spyOn(client, 'accounts').mockResolvedValue([{ id: 'a', email: 'a@example.test', provider: 'qq' }]);
  vi.spyOn(client, 'folders').mockResolvedValue([{ id: 'INBOX', name: 'Inbox' }, { id: 'Sent', name: 'Sent' }]);
  vi.spyOn(client, 'messages').mockImplementation(async (_id, folder, before) => {
    if (folder !== 'INBOX') return { messages: [], next: '', total: 0 };
    return { messages: before ? rows.slice(4) : rows.slice(0, 4), next: before ? '' : 'more', total: rows.length };
  });
  const waits = new Map(rows.map(row => [row.id, gate()]));
  const preview = vi.spyOn(client, 'preview').mockImplementation(async (_account, _folder, id) => {
    await waits.get(id)!.pending;
    return body(id);
  });
  const read = vi.spyOn(client, 'markRead').mockResolvedValue({ unread: false });
  const detail = vi.spyOn(client, 'message').mockImplementation(async (_a, _f, id) => ({ ...body(id), unread: false }));
  const store = new MailboxStore(client, vi.fn(), storage);
  return { client, store, waits, preview, read, detail };
}

it('prioritizes a click while both background slots are blocked and preloads appended pages', async () => {
  const { store, waits, preview, read, detail } = setup();
  await store.refresh();
  expect(preview.mock.calls.map(call => call[2])).toEqual(['1.1', '1.2']);
  expect(read).not.toHaveBeenCalled();
  const open = store.openMessage('1.4');
  await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('a', 'INBOX', '1.4'));
  waits.get('1.4')!.release();
  expect(await open).toBe(true);
  expect(store.snapshot().message?.body).toBe('1.4');
  await store.more();
  for (const wait of waits.values()) wait.release();
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(rows.length));
  expect(store.snapshot().messages.filter(row => !row.unread).map(row => row.id)).toEqual(['1.4']);
  expect(read).toHaveBeenCalledTimes(1);
  expect(await store.openMessage('1.3')).toBe(true);
  expect(preview).toHaveBeenCalledTimes(rows.length);
  expect(detail).not.toHaveBeenCalled();
});

it('joins an in-flight preview and only opens the latest selection', async () => {
  const { store, waits, preview, read } = setup();
  await store.refresh();
  const first = store.openMessage('1.1');
  const second = store.openMessage('1.2');
  waits.get('1.2')!.release();
  expect(await second).toBe(true);
  waits.get('1.1')!.release();
  expect(await first).toBe(false);
  expect(store.snapshot().message?.id).toBe('1.2');
  expect(preview.mock.calls.filter(call => call[2] === '1.2')).toHaveLength(1);
  expect(read.mock.calls).toEqual([['a', 'INBOX', '1.2']]);
});

it('drops queued previews and late bodies when switching folders', async () => {
  const { store, waits, preview, read } = setup();
  await store.refresh();
  const open = store.openMessage('1.1');
  await store.selectFolder('Sent');
  for (const wait of waits.values()) wait.release();
  expect(await open).toBe(false);
  expect(store.snapshot()).toMatchObject({ messages: [], message: null, error: '' });
  expect(preview).toHaveBeenCalledTimes(2);
  await store.selectFolder('INBOX');
  await vi.waitFor(() => expect(preview.mock.calls.filter(call => call[2] === '1.1')).toHaveLength(2));
  expect(read).not.toHaveBeenCalled();
});

it('recovers from a failed preview when clicked without disrupting the list', async () => {
  const { store, preview, detail, read } = setup();
  preview.mockRejectedValue(Error('client.mail.unavailable'));
  await store.refresh();
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(4));
  expect(store.snapshot().error).toBe('');
  expect(await store.openMessage('1.2')).toBe(true);
  expect(detail.mock.calls).toEqual([['a', 'INBOX', '1.2']]);
  expect(read).not.toHaveBeenCalled();
});

it('restores unopened bodies offline and leaves the cached list unread', async () => {
  let snapshot: string | null = null;
  const bodies = new Map<string, string>();
  const storage = {
    read: async () => snapshot,
    write: async (value: string) => { snapshot = value; },
    readDetail: vi.fn(async (key: string) => bodies.get(key) ?? null),
    writeDetail: async (key: string, value: string) => { bodies.set(key, value); },
  };
  const online = setup(storage);
  for (const wait of online.waits.values()) wait.release();
  await online.store.refresh();
  await vi.waitFor(() => expect(bodies.size).toBe(4));
  online.store.dispose();
  const offline = setup(storage);
  vi.mocked(offline.client.folders).mockRejectedValue(Error('client.mail.unavailable'));
  vi.mocked(offline.client.providers).mockRejectedValue(Error('client.mail.unavailable'));
  expect(await offline.store.refresh()).toBe(false);
  await vi.waitFor(() => expect(storage.readDetail.mock.calls.length).toBeGreaterThanOrEqual(8));
  expect(await offline.store.openMessage('1.3')).toBe(true);
  expect(offline.store.snapshot().message).toMatchObject({ body: '1.3', unread: true });
  expect(offline.store.snapshot().messages.every(row => row.unread)).toBe(true);
  expect(offline.detail).not.toHaveBeenCalled();
  expect(offline.preview).not.toHaveBeenCalled();
  expect(offline.read).not.toHaveBeenCalled();
});
