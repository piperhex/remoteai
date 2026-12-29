import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { fromByteArray, toByteArray } from 'base64-js';
import { ATTACHMENT_CHUNK_BYTES } from '../../../../../shared/lounge/attachments';
import { getInterfaceLanguage, setInterfaceLanguage } from '../../../../../shared/localization/interfaceLanguage';
import { displayText } from '../../../../../shared/localization/messages';
import { publishClientUpdate } from '../../../../../shared/realtime/topicStore';
import type { ReplicaChange, ReplicaEntry, ReplicaSource } from '../../../../../shared/replicas/model';
import { createWorkbookLibrary } from '../../../../../shared/workbooks/library';
import { maxWorkbookBytes, type WorkbookInfo } from '../../../../../shared/workbooks/model';
import { localStore } from '../../../../../shared/workbooks/store';
import { workbooksPath } from '../../../../../shared/workbooks/sync';
import { InvalidWorkbook, receiveWorkbook, workbookKey, type WorkbookPeers }
  from '../../../../../shared/workbooks/transfer';
import { workbookTestStore as storage } from './workbookTestStore';

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach(close => close()));
const book = (n = 1) => Uint8Array.from([80, 75, 3, 4, 0, n, 254, 255]);
const info = (): WorkbookInfo => ({ id: randomUUID(), name: 'Budget', sheet: 2, version: 1, updated: 1500 });

function account() {
  const entries = new Map<string, ReplicaEntry>(), sources = new Set<ReplicaSource>();
  const directory = {
    list: vi.fn(async () => ({ entries: [...entries.values()] })),
    put: vi.fn(async (id: string, change: ReplicaChange) => {
      const current = entries.get(id);
      if (current && current.revision !== change.revision) return { entry: current, conflict: true };
      const entry = { ...change, id, revision: change.revision + 1, modified: Date.now() };
      entries.set(id, entry);
      return { entry, conflict: false };
    }),
  };
  const device = (disk = storage(), signedIn = true) => {
    const close = vi.fn();
    const peers: WorkbookPeers = {
      bindWorkbookSource: source => {
        sources.add(source);
        return () => { sources.delete(source); };
      },
      openReader: vi.fn<WorkbookPeers['openReader']>(async file => {
        for (const source of sources) {
          const result = await source(file.id);
          if (result) return { read: result.read, close };
        }
        throw new Error('no-source');
      }),
    };
    const files = { pick: vi.fn(), save: vi.fn() };
    const library = createWorkbookLibrary({ peers, files, directory: signedIn ? directory : undefined,
      randomId: randomUUID, db: disk.db });
    const detach = library.connect();
    cleanups.push(detach);
    return { ...disk, library, peers, files, close, detach };
  };
  async function publish(bytes = book()) {
    const deviceA = device(), metadata = info();
    await deviceA.store.write(metadata, bytes);
    await deviceA.library.refresh();
    return { ...deviceA, id: metadata.id, entry: entries.get(metadata.id)! };
  }
  return { device, entries, directory, sources, publish };
}

it('upgrades signed-in legacy packages without publishing a signed-out collection or changing bytes', async () => {
  const { device, sources, entries, directory } = account();
  const legacy = storage(), metadata = info();
  await localStore(legacy.db).write(metadata, book());
  const guest = device(legacy, false);
  await guest.library.refresh();
  expect(sources.size).toBe(0);
  expect(directory.list).not.toHaveBeenCalled();
  expect(legacy.rows.get(metadata.id)).toEqual(metadata);
  const signed = device(legacy);
  await signed.library.refresh();
  expect(workbooksPath).toBe('/api/v1/workbooks');
  expect(entries.get(metadata.id)).toMatchObject({ title: 'Budget', revision: 1 });
  expect(signed.packages.get(metadata.id)).toEqual(book());
  expect(Object.keys(directory.put.mock.calls[0][1]).sort()).toEqual(['deleted', 'revision', 'title', 'versionKey']);
  expect(signed.rows.get(metadata.id)?.version).toBe(1);
  expect(signed.rows.get(metadata.id)?.sync?.pending).toBeUndefined();
  vi.mocked(signed.db.read).mockClear();
  await signed.library.refresh();
  expect(signed.db.read).not.toHaveBeenCalled();
  expect(directory.put).toHaveBeenCalledTimes(1);
});

it('lists without requesting bytes, preserves the sheet and transfers exact chunked bytes once', async () => {
  const { device, publish, sources, directory } = account();
  const bytes = new Uint8Array(2 * ATTACHMENT_CHUNK_BYTES + 17).fill(199);
  bytes.set(book());
  const author = await publish(bytes);
  const other = device();
  await other.library.refresh();
  expect(other.packages.size).toBe(0);
  expect(other.peers.openReader).not.toHaveBeenCalled();
  const [source] = sources;
  const key = author.entry.versionKey;
  expect(await source('board-' + author.id + '-' + key)).toBeUndefined();
  expect(await source('workbook-' + author.id + '-' + '0'.repeat(64))).toBeUndefined();
  await other.library.open(author.id);
  expect(other.library.current?.sheet).toBe(2);
  expect(Buffer.compare(other.library.session!.input.bytes!, bytes)).toBe(0);
  expect(other.close).toHaveBeenCalledOnce();
  author.detach();
  const restarted = device(other);
  await restarted.library.refresh();
  await restarted.library.open(author.id);
  expect(restarted.peers.openReader).not.toHaveBeenCalled();
  expect(Buffer.compare(restarted.library.session!.input.bytes!, bytes)).toBe(0);
  expect(directory.put).toHaveBeenCalledOnce();
});

it('exports an uncached package and preserves its key when renamed before transfer', async () => {
  const { publish, device, entries } = account();
  const { id, entry } = await publish();
  const other = device();
  await other.library.refresh();
  await other.library.rename(other.library.rows[0], '预算');
  await other.library.refresh();
  expect(entries.get(id)).toMatchObject({ title: '预算', versionKey: entry.versionKey, revision: 2 });
  expect(other.peers.openReader).not.toHaveBeenCalled();
  expect(await other.library.copyForReference(id)).toEqual({ name: '预算.xlsx', bytes: book() });
  expect(other.files.save).not.toHaveBeenCalled();
  expect(other.library.current).toBeUndefined();
  await other.library.exportFile(id);
  expect(other.files.save).toHaveBeenCalledWith('预算.xlsx', book());
  expect(other.library.current).toBeUndefined();
  expect(other.packages.get(id)).toEqual(book());
});

it('does not lose edits made after an accepted PUT with a dropped response, even after restart', async () => {
  const { directory, device, entries } = account();
  const author = device(), row = info();
  const apply = directory.put.getMockImplementation()!;
  directory.put.mockImplementationOnce(async (id, change) => {
    await apply(id, change);
    throw new Error('lost');
  });
  await author.store.write(row, book());
  await author.library.refresh();
  expect(author.library.offline).toBe(true);
  expect(author.rows.get(row.id)?.sync?.outgoing?.versionKey).toBe(entries.get(row.id)?.versionKey);
  await author.store.write({ ...row, version: 2 }, book(2));
  author.detach();
  const restarted = device(author);
  await restarted.library.refresh();
  expect(entries.size).toBe(1);
  expect(entries.get(row.id)?.revision).toBe(2);
  expect(restarted.rows.get(row.id)?.sync?.pending).toBeUndefined();
  expect(restarted.packages.get(row.id)).toEqual(book(2));
});

it.each(['rename', 'edit'])('combines a metadata-only rename and an edit when %s arrives first', async first => {
  const { publish, device, entries } = account();
  const author = await publish();
  const other = device();
  await other.library.refresh();
  await other.library.rename(other.library.rows[0], 'New name');
  const row = author.rows.get(author.id)!;
  await author.store.write({ ...row, version: row.version + 1 }, book(2));
  const order = first === 'rename' ? [other, author] : [author, other];
  for (const peer of order) await peer.library.refresh();
  expect(entries.size).toBe(1);
  expect(entries.get(author.id)).toMatchObject({ revision: 3, title: 'New name' });
  expect(other.peers.openReader).not.toHaveBeenCalled();
  expect(other.packages.size).toBe(0);
  await author.library.refresh();
  await other.library.refresh();
  expect(author.library.rows[0].name).toBe('New name');
  await other.library.open(author.id);
  expect(other.library.session?.input.bytes).toEqual(book(2));
  expect(author.library.issue).toBeUndefined();
  expect(other.library.issue).toBeUndefined();
});

it.each(['rename', 'edit'])('keeps the only edited copy after two renames with %s arriving first', async first => {
  const { publish, device, entries } = account();
  const author = await publish();
  const other = device();
  await other.library.refresh();
  await other.library.rename(other.library.rows[0], 'From list');
  const row = author.rows.get(author.id)!;
  await author.store.write({ ...row, version: row.version + 1, name: 'From editor' }, book(2));
  const [winner, late] = first === 'rename' ? [other, author] : [author, other];
  await winner.library.refresh();
  await late.library.refresh();
  expect(late.library.issue).toBe('changed');
  expect(entries.size).toBe(1);
  const title = first === 'rename' ? 'From list' : 'From editor';
  expect(entries.get(author.id)?.title).toBe(title);
  expect(other.packages.size).toBe(0);
  await other.library.refresh();
  await other.library.open(author.id);
  expect(other.library.current?.name).toBe(title);
  expect(other.library.session?.input.bytes).toEqual(book(2));
});

it('preserves offline changes against a concurrent deletion and never resurrects the original', async () => {
  const { publish, device, entries } = account();
  const author = await publish();
  const other = device();
  await other.library.refresh();
  await other.library.exportFile(author.id);
  const row = other.rows.get(author.id)!;
  await other.store.write({ ...row, version: row.version + 1 }, book(2));
  await author.library.remove(author.library.rows[0]);
  await author.library.refresh();
  await other.library.refresh();
  expect(other.library.issue).toBe('conflict');
  const [copy] = other.library.rows;
  expect(copy.id).not.toBe(row.id);
  expect(other.packages.get(copy.id)).toEqual(book(2));
  expect(entries.get(copy.id)?.revision).toBe(1);
  expect(entries.get(row.id)?.deleted).toBe(true);
  expect(other.packages.has(author.id)).toBe(false);
});

it('persists an offline delete but cancels it when another device has a newer revision', async () => {
  const { publish, device, directory, entries } = account();
  const author = await publish();
  const other = device();
  await other.library.refresh();
  await other.library.remove(other.library.rows[0]);
  directory.list.mockRejectedValueOnce(new Error('offline'));
  await other.library.refresh();
  expect(other.library.rows).toHaveLength(0);
  other.detach();
  await author.library.rename(author.library.rows[0], 'new name');
  await author.library.refresh();
  const restarted = device(other);
  await restarted.library.refresh();
  expect(restarted.library.issue).toBe('changed');
  expect(restarted.library.rows[0].name).toBe('new name');
  expect(entries.get(author.id)?.deleted).toBe(false);
});

it('protects the last copy during a rejected offline delete and erases it on confirmation', async () => {
  const { publish, device, sources, directory } = account();
  const author = await publish();
  const other = device();
  await other.library.refresh();
  expect(other.packages.size).toBe(0);
  await author.library.remove(author.library.rows[0]);
  directory.list.mockRejectedValueOnce(new Error('offline'));
  await author.library.refresh();
  expect(author.library.rows).toEqual([]);
  expect(await author.store.read(author.id)).toBeUndefined();
  const [source] = sources;
  const key = 'workbook-' + author.id + '-' + author.entry.versionKey;
  expect(await source(key)).toBeUndefined();
  author.detach();
  await other.library.rename(other.library.rows[0], 'New name');
  await other.library.refresh();
  other.detach();
  const restarted = device(author);
  await restarted.library.refresh();
  expect(restarted.library.rows[0].name).toBe('New name');
  expect((await restarted.store.read(author.id))?.bytes).toEqual(book());
  expect(await [...sources][0](key)).toBeDefined();
  await restarted.library.remove(restarted.library.rows[0]);
  await restarted.library.refresh();
  expect(restarted.rows.has(author.id)).toBe(false);
  expect(restarted.packages.has(author.id)).toBe(false);
});

it('rejects a truncated, oversized or tampered payload without replacing the local package', async () => {
  const { publish, device } = account();
  const { entry } = await publish();
  const other = device();
  const read = vi.mocked(other.peers.openReader);
  const original = read.getMockImplementation()!;
  for (const mode of ['truncated', 'oversized', 'salt', 'sheet', 'content']) {
    read.mockImplementationOnce(async file => {
      const source = await original(file);
      return { close: source.close, read: async (start, size) => {
        const bytes = toByteArray(await source.read(start, size));
        if (mode === 'truncated' && start) return fromByteArray(bytes.slice(1));
        if (mode === 'oversized' && !start) new DataView(bytes.buffer).setUint32(0, maxWorkbookBytes + 41);
        if (mode === 'salt' && !start) bytes[4] = 0;
        if (mode === 'sheet' && !start || mode === 'content' && start) bytes[bytes.length - 1] ^= 1;
        return fromByteArray(bytes);
      } };
    });
    await expect(receiveWorkbook(entry, other.peers, new AbortController().signal)).rejects.toThrow(InvalidWorkbook);
    expect(other.packages.size).toBe(0);
  }
  expect(other.close).toHaveBeenCalledTimes(5);
  await expect(workbookKey(randomUUID(), 0, new Uint8Array([1]))).rejects.toThrow(InvalidWorkbook);
});

it('detaches a previous account, discards late directory replies and does not overlap refreshes', async () => {
  const { directory, device, sources } = account();
  const other = device();
  let resolve!: (result: { entries: ReplicaEntry[] }) => void;
  directory.list.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const first = other.library.refresh();
  await vi.waitFor(() => expect(directory.list).toHaveBeenCalledOnce());
  const another = other.library.refresh();
  await Promise.resolve();
  other.detach();
  resolve({ entries: [{ id: randomUUID(), title: 'old', revision: 1, modified: 1,
    versionKey: 'a'.repeat(64), deleted: false }] });
  await Promise.all([first, another]);
  expect(other.rows.size).toBe(0);
  expect(sources.size).toBe(0);
  expect(directory.list).toHaveBeenCalledOnce();
});

it('publishes legacy files in order after restarting offline without opening the list', async () => {
  vi.useFakeTimers();
  try {
    const { device, directory, entries } = account();
    const disk = storage();
    const newest = { ...info(), updated: 2000 }, oldest = info();
    await localStore(disk.db).write(newest, book(2));
    await localStore(disk.db).write(oldest, book(1));
    directory.list.mockResolvedValueOnce({ entries: [] });
    directory.list.mockRejectedValueOnce(new Error('old server'));
    // The first run may end after the metadata request but before an acknowledgement.
    directory.put.mockRejectedValueOnce(new Error('unavailable')).mockRejectedValueOnce(new Error('unavailable'));
    const first = device(disk);
    await first.library.refresh();
    expect(first.library.offline).toBe(true);
    first.detach();
    const next = device(disk);
    await vi.advanceTimersByTimeAsync(1000);
    expect(entries.size).toBe(0);
    expect(next.library.offline).toBe(true);
    const failedAttempts = directory.list.mock.calls.length;
    publishClientUpdate('directories', { changed: ['notes'] });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(directory.list).toHaveBeenCalledTimes(failedAttempts);
    publishClientUpdate('directories', { changed: ['workbooks'] });
    await vi.advanceTimersByTimeAsync(1000);
    expect([...entries.keys()]).toEqual([oldest.id, newest.id]);
    expect(next.library.loaded).toBe(false);
    expect(next.library.offline).toBe(false);
    expect(next.rows.get(oldest.id)?.updated).toBe(oldest.updated);
    expect(next.rows.get(newest.id)?.updated).toBe(newest.updated);
    const calls = directory.list.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(directory.list).toHaveBeenCalledTimes(calls);
  } finally { vi.useRealTimers(); }
});

it('opens the full list when a background sync finishes during the first disk read', async () => {
  vi.useFakeTimers();
  try {
    const { publish, device } = account();
    const saved = await publish();
    saved.detach();
    const pending = info();
    await saved.store.write(pending, book(2));
    const snapshot = await saved.db.list();
    const { db, library } = device(saved);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(db, 'list').mockImplementationOnce(async () => { await gate; return snapshot; });
    const opening = library.refresh();
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(library.rows[0]?.sync?.remote?.id).toBe(pending.id));
    release();
    await opening;
    expect(library.loaded).toBe(true);
    expect(library.rows.map(row => row.sync?.remote?.id).sort()).toEqual([saved.id, pending.id].sort());
    await library.open(saved.id);
    expect(library.current?.id).toBe(saved.id);
  } finally { vi.useRealTimers(); }
});

it('uses one version key when two windows publish the same legacy package at once', async () => {
  const { device, entries, directory } = account();
  const disk = storage(), row = info();
  await localStore(disk.db).write(row, book());
  const one = device(disk), two = device(disk);
  await Promise.all([one.library.refresh(), two.library.refresh()]);
  expect(new Set(directory.put.mock.calls.map(([, change]) => change.versionKey)).size).toBe(1);
  expect(disk.rows.size).toBe(1);
  expect(disk.rows.get(row.id)?.sync?.local?.key).toEqual(entries.get(row.id)?.versionKey);
  expect(disk.rows.get(row.id)?.sync?.pending).toBeUndefined();
});

it('opens a cached version if no device has the latest online and saves edits as a new file', async () => {
  const { publish, device, entries } = account();
  const author = await publish();
  const other = device();
  await other.library.refresh();
  await other.library.exportFile(author.id);
  const row = author.rows.get(author.id)!;
  await author.store.write({ ...row, version: row.version + 1 }, book(2));
  await author.library.refresh();
  author.detach();
  await other.library.refresh();
  const { library } = other;
  await library.open(author.id);
  expect(library.stale).toBe('newer');
  expect(library.session?.input.bytes).toEqual(book());
  const key = library.session!.key;
  library.receive({ type: 'opened', key, sheet: 2 });
  library.receive({ type: 'dirty', key });
  const flush = library.flush();
  library.receive({ type: 'snapshot', key, sheet: 1, bytes: book(3), revision: 1, request: 1 });
  expect(await flush).toBe(true);
  expect(library.issue).toBe('conflict');
  expect(library.current!.id).not.toBe(author.id);
  expect(other.packages.get(library.current!.id)).toEqual(book(3));
  await library.refresh();
  expect(entries.size).toBe(2);
  expect(entries.get(author.id)?.revision).toBe(2);
  expect(author.packages.get(author.id)).toEqual(book(2));
});

it('cancels transfers and retries a cache failure without claiming the source was missing', async () => {
  const { publish, device } = account();
  const { id } = await publish();
  const { library, peers, close, db, packages } = device();
  await library.refresh();
  const open = vi.mocked(peers.openReader);
  const original = open.getMockImplementation()!;
  open.mockImplementationOnce(async file => {
    const reader = await original(file);
    library.cancelFetch();
    return reader;
  });
  await library.open(id);
  expect(close).toHaveBeenCalledOnce();
  expect(packages.size).toBe(0);
  expect(library.issue).toBeUndefined();
  vi.spyOn(db, 'mutate').mockRejectedValueOnce(new Error('quota'));
  await library.open(id);
  expect(library.issue).toBe('saveFailed');
  expect(packages.size).toBe(0);
  await library.retry();
  expect(library.issue).toBeUndefined();
  expect(library.current?.id).toBe(id);
  expect(packages.get(id)).toEqual(book());
});

it('does not cache a late download over a concurrent deletion', async () => {
  const { publish, device } = account();
  const { id } = await publish();
  const { library, store, peers, packages } = device();
  await library.refresh();
  const open = vi.mocked(peers.openReader);
  const original = open.getMockImplementation()!;
  open.mockImplementationOnce(async file => {
    const reader = await original(file);
    await store.remove(library.rows[0]);
    return reader;
  });
  await library.open(id);
  expect(library.issue).toBe('changed');
  expect(library.current).toBeUndefined();
  expect(library.rows).toHaveLength(0);
  expect(packages.size).toBe(0);
});

it('revokes open sources and pending disk lookups when switching accounts', async () => {
  const { publish, device, sources } = account();
  const author = await publish();
  const [source] = sources;
  const key = 'workbook-' + author.id + '-' + author.entry.versionKey;
  const handle = await source(key);
  expect(handle).toBeDefined();
  const recipient = device();
  await recipient.library.refresh();
  const request = recipient.library.open(author.id);
  recipient.detach();
  await request;
  expect(recipient.peers.openReader).not.toHaveBeenCalled();
  expect(recipient.library.current).toBeUndefined();
  author.detach();
  expect(await source(key)).toBeUndefined();
  await expect(handle!.read(0, 4)).rejects.toThrow(InvalidWorkbook);
});

it('switches locally bundled sync prompts without changing the published name or version', async () => {
  const { publish, directory } = account();
  const author = await publish();
  const original = getInterfaceLanguage();
  const labels = new Set<string>();
  const keys = ['localOnly', 'privacy', 'offline', 'pending', 'local', 'remote', 'updateAvailable', 'fetching',
    'missing', 'newer', 'latest', 'removed', 'invalid', 'conflict', 'changed', 'refresh'];
  try {
    for (const language of ['zh', 'en', 'ja', 'ru'] as const) {
      setInterfaceLanguage(language);
      const texts = keys.map(key => displayText('client.workbooks.' + key));
      expect(texts.every(text => text && !text.includes('client.workbooks.'))).toBe(true);
      labels.add(displayText('client.workbooks.refresh'));
      const prompt = displayText('client.workbooks.confirmSyncedDelete', { name: author.entry.title });
      expect(prompt).toContain('Budget');
      await author.library.refresh();
      expect(author.library.rows[0].sync?.remote).toEqual(author.entry);
    }
    expect(labels.size).toBe(4);
    expect(directory.put).toHaveBeenCalledOnce();
  } finally { setInterfaceLanguage(original); }
});

it('leaves an entire workbook branch intact if a second window saved after confirmation', async () => {
  const { library, store } = account().device(storage(), false);
  const first = info(), second = { ...info(), name: 'Review' };
  await store.write(first, book(1));
  await store.write(second, book(2));
  await library.refresh();
  const parent = library.folders.create('Reports')!;
  const child = library.folders.create('Revised', parent)!;
  library.move({ kind: 'file', id: first.id }, parent);
  library.move({ kind: 'file', id: second.id }, child);
  const snapshot = library.folderRemoval(parent)!;
  await store.write({ ...second, version: 2 }, book(3));
  await snapshot.remove();
  expect(library.issue).toBe('folderChanged');
  expect((await store.read(first.id))?.bytes).toEqual(book(1));
  expect((await store.read(second.id))?.bytes).toEqual(book(3));
  expect(library.folders.index.tree.folders).toHaveLength(2);
  expect(library.folders.index.tree.placements).toHaveLength(2);
  await library.folderRemoval(parent)!.remove();
  expect(await store.list()).toEqual([]);
  expect(library.folders.index.tree.folders).toEqual([]);
  expect(library.folders.index.tree.placements).toEqual([]);
});
