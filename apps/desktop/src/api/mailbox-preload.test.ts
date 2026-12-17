import { afterEach, expect, it, vi } from 'vitest';
import { createMailboxClient, type MailMessage, type MailSummary } from '../../../../shared/mailbox/client';
import { MailboxStore } from '../../../../shared/mailbox/store';
import type { MailboxCacheStorage } from '../../../../shared/mailbox/cache';

afterEach(() => { vi.useRealTimers(); });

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
  store.setVisibleRange(0, 4);
  return { client, store, waits, preview, read, detail };
}

it('prioritizes a click while both slots are blocked and preloads appended rows once visible', async () => {
  const { store, waits, preview, read, detail } = setup();
  await store.refresh();
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
  expect(preview.mock.calls.map(call => call[2])).toEqual(['1.1', '1.2']);
  expect(read).not.toHaveBeenCalled();
  const open = store.openMessage('1.4');
  await vi.waitFor(() => expect(preview).toHaveBeenCalledWith('a', 'INBOX', '1.4', expect.any(AbortSignal)));
  waits.get('1.4')!.release();
  expect(await open).toBe(true);
  expect(store.snapshot().message?.body).toBe('1.4');
  expect(preview.mock.calls.slice(0, 2).every(call => call[3]?.aborted)).toBe(true);
  store.closeMessage();
  await store.more();
  store.setVisibleRange(2, 6);
  for (const wait of waits.values()) wait.release();
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(rows.length));
  expect(preview.mock.calls.map(call => call[2])).toEqual(['1.1', '1.2', '1.4', '1.3', '1.5', '1.6']);
  expect(store.snapshot().messages.filter(row => !row.unread).map(row => row.id)).toEqual(['1.4']);
  expect(read).toHaveBeenCalledTimes(1);
  expect(await store.openMessage('1.3')).toBe(true);
  expect(preview).toHaveBeenCalledTimes(rows.length);
  expect(detail).not.toHaveBeenCalled();
});

it('joins an in-flight preview and only opens the latest selection', async () => {
  const { store, waits, preview, read } = setup();
  await store.refresh();
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
  const first = store.openMessage('1.1');
  const second = store.openMessage('1.2');
  store.setVisibleRange(0, 0);
  expect(preview.mock.calls[0][3]?.aborted).toBe(true);
  expect(preview.mock.calls[1][3]?.aborted).toBe(false);
  waits.get('1.2')!.release();
  expect(await second).toBe(true);
  waits.get('1.1')!.release();
  expect(await first).toBe(false);
  expect(store.snapshot().message?.id).toBe('1.2');
  expect(preview.mock.calls.filter(call => call[2] === '1.2')).toHaveLength(1);
  expect(read.mock.calls).toEqual([['a', 'INBOX', '1.2']]);
});

it('releases a selected preview when the user backs out or the session ends', async () => {
  const { store, waits, preview, read, detail } = setup();
  await store.refresh();
  const first = store.openMessage('1.1');
  await vi.waitFor(() => expect(preview).toHaveBeenCalledOnce());
  store.cancelOpen();
  expect(preview.mock.calls[0][3]?.aborted).toBe(true);
  waits.get('1.1')!.release();
  expect(await first).toBe(false);
  const second = store.openMessage('1.2');
  await vi.waitFor(() => expect(preview.mock.calls.some(call => call[2] === '1.2')).toBe(true));
  store.dispose();
  expect(preview.mock.calls.every(call => call[3]?.aborted)).toBe(true);
  for (const wait of waits.values()) wait.release();
  expect(await second).toBe(false);
  expect(detail).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
});

it('drops queued previews and late bodies when switching folders', async () => {
  const { store, waits, preview, read } = setup();
  await store.refresh();
  await vi.waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
  const open = store.openMessage('1.1');
  await store.selectFolder('Sent');
  expect(preview.mock.calls.every(call => call[3]?.aborted)).toBe(true);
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
  vi.mocked(offline.client.accounts).mockRejectedValue(Error('client.mail.unavailable'));
  vi.mocked(offline.client.messages).mockRejectedValue(Error('client.mail.unavailable'));
  expect(await offline.store.refresh()).toBe(false);
  await vi.waitFor(() => expect(storage.readDetail.mock.calls.length).toBeGreaterThanOrEqual(8));
  expect(await offline.store.openMessage('1.3')).toBe(true);
  expect(offline.store.snapshot().message).toMatchObject({ body: '1.3', unread: true });
  expect(offline.store.snapshot().messages.every(row => row.unread)).toBe(true);
  expect(offline.detail).not.toHaveBeenCalled();
  expect(offline.preview).not.toHaveBeenCalled();
  expect(offline.read).not.toHaveBeenCalled();
});

it.each([false, true])('waits for the account before sending a cached read receipt (online=%s)', async online => {
  let raw: string | null = null;
  const bodies = new Map<string, string>();
  const storage = {
    read: async () => raw, write: async (value: string) => { raw = value; },
    readDetail: async (key: string) => bodies.get(key) ?? null,
    writeDetail: async (key: string, value: string) => { bodies.set(key, value); },
  };
  const before = setup(storage);
  for (const wait of before.waits.values()) wait.release();
  await before.store.refresh();
  await vi.waitFor(() => expect(bodies.size).toBe(4));
  before.store.dispose();
  const { client, store, read, detail } = setup(storage);
  const hold = gate();
  vi.mocked(client.accounts).mockImplementationOnce(async () => {
    await hold.pending;
    if (!online) throw Error('client.mail.unavailable');
    return [{ id: 'a', email: 'a@example.test', provider: 'qq' }];
  });
  const pending = store.refresh();
  await vi.waitFor(() => expect(store.snapshot().messages).toHaveLength(4));
  expect(await store.openMessage('1.1')).toBe(true);
  expect(store.snapshot().message?.body).toBe('1.1');
  expect(read).not.toHaveBeenCalled();
  hold.release();
  expect(await pending).toBe(online);
  expect(read).toHaveBeenCalledTimes(online ? 1 : 0);
  expect(detail).not.toHaveBeenCalled();
  expect(store.snapshot().message?.unread).toBe(!online);
  store.dispose();
});

it('waits for scrolling to settle and bounds work to a small visible window regardless of history depth', async () => {
  vi.useFakeTimers();
  const { store, client, preview, read } = setup();
  const history = Array.from({ length: 3_000 }, (_, i) => ({ ...rows[0], id: '1.' + (i + 1) }));
  vi.mocked(client.messages).mockResolvedValue({ messages: history, next: '', total: history.length });
  preview.mockImplementation(async (_a, _f, id) => ({ ...body('1.1'), id }));
  store.setVisibleRange(0, 0);
  await store.refresh();
  await vi.advanceTimersByTimeAsync(500);
  expect(preview).not.toHaveBeenCalled();
  for (const start of [100, 300, 600, 1200]) {
    store.setVisibleRange(start, start + 15);
    await vi.advanceTimersByTimeAsync(50);
  }
  expect(preview).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(preview.mock.calls.map(call => call[2])).toEqual(history.slice(1200, 1206).map(row => row.id));
  store.setVisibleRange(1203, 1207);
  await vi.advanceTimersByTimeAsync(500);
  expect(preview).toHaveBeenCalledTimes(7);
  expect(preview.mock.calls.at(-1)?.[2]).toBe('1.1207');
  store.setVisibleRange(2500, 2506);
  store.dispose();
  await vi.advanceTimersByTimeAsync(500);
  expect(preview).toHaveBeenCalledTimes(7);
  expect(read).not.toHaveBeenCalled();
});

it('cancels offscreen work and pauses until the pending next page can render', async () => {
  vi.useFakeTimers();
  const { store, client, preview, waits } = setup();
  await store.refresh();
  await vi.advanceTimersByTimeAsync(200);
  store.setVisibleRange(1, 4);
  expect(preview.mock.calls[0][3]?.aborted).toBe(true);
  expect(preview.mock.calls[1][3]?.aborted).toBe(false);
  const page = gate();
  vi.mocked(client.messages).mockImplementationOnce(async () => {
    await page.pending;
    return { messages: rows.slice(4), next: '', total: rows.length };
  });
  const loading = store.more();
  expect(preview.mock.calls[1][3]?.aborted).toBe(true);
  for (const wait of waits.values()) wait.release();
  await vi.advanceTimersByTimeAsync(700);
  expect(preview).toHaveBeenCalledTimes(2);
  page.release();
  await loading;
  store.setVisibleRange(4, 6);
  await vi.advanceTimersByTimeAsync(200);
  expect(preview.mock.calls.map(call => call[2])).toEqual(['1.1', '1.2', '1.5', '1.6']);
  store.setListVisible(false);
  await vi.advanceTimersByTimeAsync(700);
  expect(preview).toHaveBeenCalledTimes(4);
});

it('forwards preview cancellation through the transport without changing older requests', async () => {
  const request = vi.fn().mockResolvedValue(body('1.1'));
  const client = createMailboxClient(request);
  const path = '/api/mailbox/accounts/a/messages/1.1/preview?folder=INBOX';
  const controller = new AbortController();
  await client.preview('a', 'INBOX', '1.1', controller.signal);
  await client.preview('a', 'INBOX', '1.1');
  expect(request.mock.calls).toEqual([[path, 'GET', undefined, controller.signal], [path, 'GET']]);
});
