import { expect, it, vi } from 'vitest';
import type { GuiState, QueuedMessage } from '../../../../../shared/conversation/types';
import { QueueJournal, type QueueSnapshot, type QueueStorage } from './queueJournal';

const message: QueuedMessage = { id: 'one', text: 'keep this draft', images: ['data:image/png;base64,YQ=='],
  skills: [{ name: 'review', path: '/skills/review' }], clientId: 'remote-receipt', transferMode: 'direct',
  attachments: [{ kind: 'file', name: 'note.txt', path: '', data: 'aGVsbG8=' }],
  model: 'model', effort: 'high', access: 'read-only' };

function fixture(threads: GuiState['queued'] = {}) {
  let disk: QueueSnapshot = structuredClone({ revision: 0, threads });
  const storage: QueueStorage = {
    read: vi.fn(async () => structuredClone(disk)),
    save: vi.fn(async snapshot => {
      if (snapshot.revision !== disk.revision) throw new Error('stale writer');
      disk = structuredClone({ ...snapshot, revision: disk.revision + 1 });
      return structuredClone(disk);
    }),
  };
  const client = async () => {
    let view: GuiState['queued'] = {};
    const failed = vi.fn();
    const journal = new QueueJournal(storage, threads => {
      view = threads;
      journal.remember(threads); // Match the controller's synchronous patch subscription.
    }, failed);
    await journal.restore();
    return { journal, failed, view: () => view, change: (threads: GuiState['queued']) => {
      view = threads; journal.remember(threads); return journal.saved();
    } };
  };
  return { storage, client, disk: () => disk };
}

it('reconciles stale windows repeatedly without losing other threads or complete remote drafts', async () => {
  const store = fixture(); const first = await store.client(); const second = await store.client();
  await first.change({ first: [message] });
  await second.change({ second: [{ ...message, id: 'two' }] });
  await first.change({ first: [{ ...message, text: 'edited locally' }] });
  expect(store.disk().threads).toEqual({ first: [{ ...message, text: 'edited locally' }],
    second: [{ ...message, id: 'two' }] });
  expect(first.failed).not.toHaveBeenCalled(); expect(second.failed).not.toHaveBeenCalled();
  expect(store.storage.save).toHaveBeenCalledTimes(5);
});

it('keeps simultaneous additions in the same conversation', async () => {
  const store = fixture(); const first = await store.client(); const second = await store.client();
  await Promise.all([first.change({ thread: [message] }),
    second.change({ thread: [{ ...message, id: 'two' }] })]);
  expect(store.disk().threads.thread.map(item => item.id)).toEqual(['one', 'two']);
});

it('drops a full set of legacy empty queues on restore and on conflict without losing either draft', async () => {
  const empty = Object.fromEntries(Array.from({ length: 999 }, (_, i) => [`old-${i}`, []]));
  const store = fixture({ ...empty, remote: [] });
  const client = await store.client();
  expect(client.view()).toEqual({});
  expect(store.storage.save).not.toHaveBeenCalled();

  const other = { ...message, id: 'remote' };
  store.disk().threads = { ...empty, remote: [other] };
  store.disk().revision++;
  await client.change({ ...client.view(), local: [message] });
  expect(client.view()).toEqual({ local: [message], remote: [other] });
  expect(store.disk().threads).toEqual(client.view());
  expect(client.view().local[0]).toBe(message);
});

it('never resurrects a message sent or deleted by another window', async () => {
  const store = fixture({ thread: [message] });
  const first = await store.client(); const second = await store.client();
  await first.change({ thread: [] });
  await second.change({ thread: [{ ...message, busy: true }, { ...message, id: 'new' }] });
  expect(store.disk().threads.thread).toEqual([{ ...message, id: 'new' }]);
  expect(second.view().thread).toEqual([{ ...message, id: 'new' }]);
});

it('does not grant a second dispatch claim even when both windows set identical busy fields', async () => {
  const store = fixture({ thread: [message] });
  const first = await store.client(); const second = await store.client();
  const claim = { ...message, busy: true };
  await first.change({ thread: [{ ...message, busy: true }] });
  await second.change({ thread: [claim] });
  expect(second.view().thread[0]).toEqual(claim);
  expect(second.view().thread[0]).not.toBe(claim);
  expect(store.disk().threads.thread[0].busy).toBe(true);
});

it('preserves a concurrent edit and reorder instead of overwriting it with stale settings', async () => {
  const two = { ...message, id: 'two' };
  const store = fixture({ thread: [message, two] });
  const first = await store.client(); const second = await store.client();
  await first.change({ thread: [two, { ...message, text: 'new content', effort: 'low' }] });
  await second.change({ thread: [{ ...message, model: 'old selection' }, two] });
  expect(store.disk().threads.thread).toEqual([two, { ...message, text: 'new content', effort: 'low' }]);
});

it('includes edits made while the conflicting write is waiting', async () => {
  const store = fixture(); const first = await store.client(); const second = await store.client();
  await first.change({ other: [message] });
  let release!: () => void;
  vi.mocked(store.storage.save).mockImplementationOnce(() => new Promise((_resolve, reject) => {
    release = () => reject(new Error('stale writer'));
  }));
  const original = second.change({ thread: [message] });
  await Promise.resolve();
  const edited = second.change({ thread: [{ ...message, text: 'latest edit' }, { ...message, id: 'new' }] });
  release(); await Promise.all([original, edited]);
  expect(store.disk().threads).toEqual({ other: [message],
    thread: [{ ...message, text: 'latest edit' }, { ...message, id: 'new' }] });
});

it('bounds conflict retries, retains the draft and permits the next explicit attempt', async () => {
  const store = fixture(); const client = await store.client();
  const save = store.storage.save;
  store.storage.save = vi.fn(async () => { store.disk().revision++; throw new Error('busy writers'); });
  await expect(client.change({ thread: [message] })).rejects.toThrow('busy writers');
  expect(store.storage.save).toHaveBeenCalledTimes(3);
  expect(client.view().thread).toEqual([message]);
  store.storage.save = save;
  await client.change(client.view());
  expect(store.disk().threads.thread).toEqual([message]);
});

it('keeps unsaved messages and surfaces storage failures without looping or resetting the revision', async () => {
  const store = fixture(); const client = await store.client();
  const save = store.storage.save;
  store.storage.save = vi.fn(async () => { throw new Error('disk full'); });
  await expect(client.change({ thread: [message] })).rejects.toThrow('disk full');
  expect(store.storage.save).toHaveBeenCalledOnce();
  expect(client.view().thread).toEqual([message]);
  store.storage.save = save;
  await client.change(client.view());
  expect(store.disk().threads.thread).toEqual([message]);
});

it('synchronizes invalidations without writes and ignores old notifications', async () => {
  const store = fixture({ thread: [message] }); const client = await store.client();
  store.disk().threads.thread = []; store.disk().revision++;
  await client.journal.synchronize(1);
  expect(client.view()).toEqual({});
  const reads = vi.mocked(store.storage.read).mock.calls.length;
  await client.journal.synchronize(1); await client.journal.synchronize(0);
  expect(store.storage.read).toHaveBeenCalledTimes(reads);
  expect(store.storage.save).not.toHaveBeenCalled();
});

it('persists a new local mutation triggered while publishing a synchronized snapshot', async () => {
  const store = fixture(); let reacting = false;
  const journal = new QueueJournal(store.storage, threads => {
    journal.remember(threads);
    if (reacting) journal.remember({ ...threads, local: [message] });
  }, vi.fn());
  await journal.restore(); reacting = true;
  store.disk().threads.remote = [{ ...message, id: 'remote' }]; store.disk().revision++;
  await journal.synchronize(1); await journal.saved();
  expect(store.disk().threads).toEqual({ local: [message], remote: [{ ...message, id: 'remote' }] });
});
